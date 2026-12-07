# Downloads

Release binaries are intentionally **not** committed. The static site serves
them from:

```text
/downloads/ActiveFrequency-Windows-x64.exe
/downloads/ActiveFrequency-macOS-Universal.dmg
/downloads/ActiveFrequency-Linux-x64.AppImage
/downloads/ActiveFrequency-Linux-x64.deb
/downloads/ActiveFrequency-Linux-x64.rpm
/ota/v<version>/af-win.part0
/ota/v<version>/af-linux-x64.part0 … part4
```

Run `scripts/build-all.sh` to produce local artifacts, then
`scripts/split-ota.sh` and `scripts/release-manifest.ps1` to publish them in the
same layout as the live site.
