// Copies the final Windows executables from electron-builder's output
// (dist-electron/) into release/, keeping release/ clean.
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const outDir = path.join(root, "dist-electron");
const releaseDir = path.join(root, "release");
const wanted = ["Kotoba-Setup.exe", "Kotoba-Portable.exe"];
const forbiddenInRelease = [
  "Kotoba-Data",
  "Kotoba-Dev",
  "Kotoba-Preview",
  "Local Storage",
  "IndexedDB",
  "gemini-key.bin",
  "settings.json",
  "migration.json",
  "profile-meta.json",
  "smoke-test.json",
];

fs.mkdirSync(releaseDir, { recursive: true });

for (const name of forbiddenInRelease) {
  const target = path.join(releaseDir, name);
  if (fs.existsSync(target)) {
    fs.rmSync(target, { recursive: true, force: true });
    console.log(`[collect-release] removed forbidden artifact from release/: ${name}`);
  }
}

let copied = 0;
for (const name of wanted) {
  const src = path.join(outDir, name);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(releaseDir, name));
    const mb = (fs.statSync(src).size / 1024 / 1024).toFixed(1);
    console.log(`[collect-release] release/${name} (${mb} MB)`);
    copied++;
  }
}

if (copied === 0) {
  console.error("[collect-release] no executables found in dist-electron/");
  process.exit(1);
}
