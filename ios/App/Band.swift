import CoreBluetooth
import Foundation

/// Live heart rate from the band over the standard Bluetooth heart rate service.
/// Connects only during a session, to spare the band's battery.
@MainActor
final class Band: NSObject, @preconcurrency CBCentralManagerDelegate, @preconcurrency CBPeripheralDelegate {
    private static let service = CBUUID(string: "180D")
    private static let measurement = CBUUID(string: "2A37")
    private static let savedKey = "band.id"

    /// state, bpm, message, nearby bands
    var onChange: ((_ state: String, _ bpm: Int?, _ error: String, _ found: [[String: String]]) -> Void)?
    private var central: CBCentralManager?
    private var band: CBPeripheral?
    private var nearby: [UUID: CBPeripheral] = [:]
    private var wanted = false
    private var chosen: UUID?
    private var giveUp: Timer?
    private var pick: Timer?
    private var lastBeat = Date.distantPast
    private var watchdog: Timer?

    private var saved: UUID? { UserDefaults.standard.string(forKey: Self.savedKey).flatMap(UUID.init) }
    var isKnown: Bool { saved != nil }
    private func tell(_ s: String, _ bpm: Int? = nil, _ e: String = "") {
        onChange?(s, bpm, e, nearby.values.map { ["id": $0.identifier.uuidString, "name": $0.name ?? "Unnamed device"] }.sorted { $0["name"]! < $1["name"]! })
    }

    func connect(id: String? = nil) {
        wanted = true
        chosen = id.flatMap(UUID.init) ?? saved
        if central == nil { central = CBCentralManager(delegate: self, queue: .main) } else { look() }
    }

    func disconnect() {
        wanted = false
        giveUp?.invalidate(); watchdog?.invalidate(); pick?.invalidate(); pick = nil
        central?.stopScan()
        if let band { central?.cancelPeripheralConnection(band) }
        band = nil
        nearby = [:]
        tell("off")
    }

    private func look() {
        guard wanted, let c = central else { return }
        switch c.state {
        case .poweredOn: break
        case .unauthorized: tell("off", nil, "Bluetooth is not allowed for this app. Turn it on in Settings."); return
        case .poweredOff: tell("off", nil, "Bluetooth is off."); return
        case .unsupported: tell("off", nil, "This device has no Bluetooth."); return
        default: return
        }
        if let id = chosen, let p = nearby[id] ?? c.retrievePeripherals(withIdentifiers: [id]).first { return join(p) }
        // Google Health usually holds a connection to the band already. iOS lets both apps use it.
        for p in c.retrieveConnectedPeripherals(withServices: [Self.service]) { nearby[p.identifier] = p }
        tell("searching")
        if !nearby.isEmpty { pickSoon() }
        c.scanForPeripherals(withServices: [Self.service])
        giveUp?.invalidate()
        giveUp = Timer.scheduledTimer(withTimeInterval: 45, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.band == nil else { return }
                // Keeps looking, so the band connects as soon as sharing is turned on.
                self.tell("searching", nil, "No band found yet. Turn on Share heart rate in the Google Health app: Connections, Fitbit Air.")
            }
        }
    }

    private func join(_ p: CBPeripheral) {
        giveUp?.invalidate()
        central?.stopScan()
        band = p
        p.delegate = self
        tell("connecting")
        // No time limit: iOS connects as soon as the band is in reach, also with the phone locked.
        central?.connect(p)
    }

    func centralManagerDidUpdateState(_ c: CBCentralManager) { look() }

    func centralManager(_ c: CBCentralManager, didDiscover p: CBPeripheral, advertisementData: [String: Any], rssi: NSNumber) {
        nearby[p.identifier] = p
        guard band == nil else { return }
        if p.identifier == chosen { return join(p) }
        tell("searching")
        pickSoon()
    }

    /// The first time: waits a moment for others to show up, then takes the only Fitbit, or the only
    /// device there is. With more than one the page asks, so nobody connects to a stranger's.
    private func pickSoon() {
        guard pick == nil else { return }
        pick = Timer.scheduledTimer(withTimeInterval: 3, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.pick = nil
                guard self.wanted, self.band == nil else { return }
                let all = Array(self.nearby.values)
                let fitbits = all.filter { ($0.name ?? "").range(of: "fitbit|google|\\bair\\b", options: [.regularExpression, .caseInsensitive]) != nil }
                if let p = fitbits.count == 1 ? fitbits[0] : all.count == 1 ? all[0] : nil { self.join(p) }
            }
        }
    }

    func centralManager(_ c: CBCentralManager, didConnect p: CBPeripheral) {
        lastBeat = Date()
        p.discoverServices([Self.service])
        watchdog?.invalidate()
        // A connection can go silent without being reported as lost.
        watchdog = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, let b = self.band, Date().timeIntervalSince(self.lastBeat) > 20 else { return }
                self.lastBeat = Date()
                self.central?.cancelPeripheralConnection(b)
            }
        }
    }
    func centralManager(_ c: CBCentralManager, didFailToConnect p: CBPeripheral, error: Error?) { again(p) }
    func centralManager(_ c: CBCentralManager, didDisconnectPeripheral p: CBPeripheral, error: Error?) { again(p) }
    private func again(_ p: CBPeripheral) {
        watchdog?.invalidate()
        guard wanted, p == band else { return }
        tell("lost")
        central?.connect(p)
    }

    func peripheral(_ p: CBPeripheral, didDiscoverServices error: Error?) {
        for s in p.services ?? [] where s.uuid == Self.service { p.discoverCharacteristics([Self.measurement], for: s) }
    }
    func peripheral(_ p: CBPeripheral, didDiscoverCharacteristicsFor s: CBService, error: Error?) {
        for ch in s.characteristics ?? [] where ch.uuid == Self.measurement { p.setNotifyValue(true, for: ch) }
    }
    func peripheral(_ p: CBPeripheral, didUpdateValueFor ch: CBCharacteristic, error: Error?) {
        guard let d = ch.value, let bpm = Self.parse(d) else { return }
        lastBeat = Date()
        if saved != p.identifier { UserDefaults.standard.set(p.identifier.uuidString, forKey: Self.savedKey) }
        tell("live", bpm)
    }

    /// Flags, then an 8 or 16 bit value.
    static func parse(_ d: Data) -> Int? {
        let b = [UInt8](d)
        guard b.count >= 2 else { return nil }
        let wide = b[0] & 1 == 1
        guard !wide || b.count >= 3 else { return nil }
        let v = wide ? Int(b[1]) | Int(b[2]) << 8 : Int(b[1])
        return (25...250).contains(v) ? v : nil
    }
}
