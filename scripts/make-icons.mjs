// Renders the PNG app icons from public/icons/icon.svg. Needs Google Chrome and macOS (sips).
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'icons-'));
const big = join(dir, 'icon.png');
writeFileSync(join(dir, 'i.html'), `<style>body{margin:0}svg{display:block;width:1024px;height:1024px}</style>${readFileSync('public/icons/icon.svg', 'utf8')}`);
execFileSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless', `--user-data-dir=${join(dir, 'p')}`, '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1024,1024', `--screenshot=${big}`, `file://${join(dir, 'i.html')}`], { stdio: 'ignore', timeout: 40_000 });
copyFileSync(big, 'ios/App/Assets.xcassets/AppIcon.appiconset/icon.png');
for (const [file, px] of [['icon-512', 512], ['icon-192', 192], ['apple-touch-icon', 180]]) execFileSync('sips', ['-z', px, px, big, '--out', `public/icons/${file}.png`].map(String), { stdio: 'ignore' });
rmSync(dir, { recursive: true, force: true });
console.log('icons written');
