# The iPhone app

One app: the whole website, plus what a website cannot do on an iPhone.

| | Website | App |
|---|---|---|
| Everything on Today, Trends, Coach, gym log | yes | yes, the same pages |
| Running and training with the phone locked | no | yes |
| Pace, distance and heart rate on the lock screen, with a pause button | no | yes |
| Live heart rate from the band | no (Safari has no Bluetooth) | yes |
| Voice control while running: "pace", "pause", "target five thirty" | only with the screen on | yes, also locked |
| Alarm that rings on silent and in Focus | no | yes, iOS 26 or newer |
| Home and Lock Screen widget | needs a separate app | yes |

The pages come from your server, so changes there show up without installing again. If the server is down, a session is kept on the phone and uploaded later.

## Install

You need a Mac with Xcode, a cable once, and a free Apple ID. No paid developer account.

1. Deploy this branch to the server: `npm run deploy`. Put `PUBLIC_URL=https://…` in `.deploy.env`.
2. Run `ios/build.sh setup`. It writes `ios/Local.xcconfig` (git-ignored) with your address and a made-up bundle id.
3. Open `ios/FitbitHub.xcodeproj`. In Xcode > Settings > Accounts, add your Apple ID.
4. For both targets, FitbitHub and HubWidget: Signing & Capabilities > pick your Personal Team. Xcode writes the team id into the project file: do not commit that line.
5. Connect the iPhone, turn on Settings > Privacy & Security > Developer Mode, choose the phone at the top of Xcode and press Run.
6. On the phone: Settings > General > VPN & Device Management > trust your Apple ID. Open the app and log in.
7. In Google Health, turn on heart rate sharing for the band once. Say yes when the app asks for location, Bluetooth, microphone, speech and alarms.

If the phone runs a newer iOS than your Xcode knows, update Xcode first: iOS 27 needs Xcode 27, which needs macOS 26.6 and an Apple silicon Mac.

Steps during a session come from the iPhone when you carry it, and from the band after it syncs. The band only shares heart rate live.

## The 7 days

Apple lets apps signed with a free Apple ID run for 7 days. Then they must be signed again; nothing you saved is lost.

- [SideStore](https://sidestore.io) can renew the app on the phone itself, over Wi-Fi. It takes a one-time setup with a computer. Install the file from `ios/build.sh ipa` with it. It can fail now and then, so look at it once a week.
- Or press Run in Xcode again within the 7 days.

An alarm in an app that has expired may not ring. Keep the Clock app's alarm for anything you cannot miss.

## Limits

- Google Health must stay installed: the band sends its data through it.
- The band cannot be made to vibrate from here. Google offers no way for other apps to set its alarms.
- The app cannot read or change alarms in the Clock app.
- Voice commands are English and are understood on the phone itself. If the run screen says it needs dictation, turn on Dictation with English under Settings > General > Keyboard. "Hey Siri, pace in Fitbit Hub" works without it.
- With music on, the iPhone's own microphone listens, because using the headphones' microphone would make the music sound like a phone call. In a deep pocket it may not hear you; Siri does.
- The band is connected only during a session. Sharing heart rate uses some of its battery.

## Tested

In the iOS 26 simulator, with a simulated route and invented heart rate: a run in the background and with the phone locked, pause from the lock screen, recovery after the app was killed, finishing with the server down and uploading later, a session in another mode, an alarm with the app closed and the phone locked, and voice commands from a recording, after long silences.

On a real iPhone it installs, opens, logs in and finds the band.

Not tested yet: a full session on a real phone, real GPS, voice control outdoors and over music, Siri phrases, battery use, and SideStore.
