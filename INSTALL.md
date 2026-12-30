# Installing SwiftDrop on iPad / iPhone (IPA guide)

The iPad / iPhone app is a **tiny native wrapper** (82,785 bytes — about 81 KB) around the same
SwiftDrop web app you already use in the browser: the exact same transfer engine,
plus iPad-friendly touches (native share sheet for received files, in-app photo/video
preview, alerts that actually work, offline screen).

It ships as an **unsigned IPA** — Apple does not allow unsigned apps to be installed
directly, so you sign it with your own free Apple ID using a PC tool (Sideloadly or
AltStore). No jailbreak, no App Store, no developer account needed.

- **IPA download (always the latest build):** https://swiftdrop.area-directory.workers.dev/SwiftDrop.ipa
- **GitHub Releases:** https://github.com/mhdhamduuu/swiftdrop/releases
- **Package:** `com.mhdhamduuu.swiftdrop` · version 1.0.0
- **Minimum iOS / iPadOS:** **14.3** (iPhone 6s and newer, iPad Air 2 and newer,
  iPad mini 4 and newer, iPad 5th generation and newer, all iPad Pro models).
- **Devices:** iPhone + iPad (`UIDeviceFamily 1,2`), portrait and landscape, Split View.
- **iPad 2 / 32-bit iOS 9–14.2:** this IPA will **not** install or run — use **Relay
  mode** in Safari (see below).

---

## Why iOS 14.3 and not iPad 2 (iOS 9.3.5)?

This is a hard platform limit, not a choice:

- An **original iPad 2 (2011) stops at iOS 9.3.5**. Every iPhone/iPad WebRTC browser
  arrived with iOS 11 (Safari) — iOS 9 cannot make peer-to-peer WebRTC connections
  in any browser or app, and Apple's Xcode 16 toolchain cannot build apps for iOS
  versions below 12 at all (Xcode 13 was the last that could).
- Apple only turned on **WebRTC inside WKWebView (the embedded browser an app uses)
  in iOS 14.3**. Before that, a native wrapper could show the UI but could never
  connect the transfer channel.

So: **this IPA cannot be installed on an iPad 2 (iOS 9.3.5, 32-bit armv7)** — the
Sideloadly error for this IPA on an iPad 2 is expected, and a 32-bit build cannot be
produced with current Xcode toolchains (they no longer build armv7 / iOS 9). Any iPad
that can update to **iPadOS 14.3 or newer** works with this IPA. On a newer iPad the
web version at https://swiftdrop.area-directory.workers.dev/ works too — the IPA just
makes it a real home-screen app with proper save-to-Photos / save-to-Files support.

### iPad 2 instead? Use Relay mode (no IPA, works in Safari)

For an iPad 2 (or any iPhone/iPad stuck on iOS 9–14.2), open
**https://swiftdrop.area-directory.workers.dev/relay** in Safari on **both** devices
(the main URL redirects old browsers there automatically). It is a separate lightweight
web page, not a native app and not peer-to-peer:

1. On the iPad 2, open Safari → `/relay` → **Share** (or the **+**) → **Add to Home
   Screen** to get a SwiftDrop Relay icon.
2. One device taps **Create a code**; the other types the same 6-letter code and taps
   **Join with code**.
3. Tap **Choose photos & videos** or **Choose any file** to send. The other device taps
   **Receive** when the card appears.

Honest limits of Relay mode on iPad 2 (iOS 9 Safari):
- Files are **temporarily stored on the SwiftDrop relay (Cloudflare)** and deleted
  after 30 minutes without activity or when you tap **Done**. Max **64 MB per file**,
  256 MB per code. This is not end-to-end encrypted P2P like the main app.
- **Photos:** after **Receive**, touch and hold the photo (or tap **Open image**) →
  **Save Image** to save it to Photos (works on iOS 9 Safari). Received files now stream
  from a normal HTTPS relay URL instead of a blob link, which Safari 9 opens more reliably.
- **Videos:** stream in the page (with byte ranges), but iOS 9 Safari has no way to save
  them to Photos from the browser. Receive them on a newer device/PC for saving.
- **Other files:** tap **Open file** — iOS 9 Safari can display PDFs, text, images and
  some document types in its native viewer; it still cannot save arbitrary downloads
  (ZIP/APK/EXE or types it can't preview). Receive those on a newer device/PC.
- Not tested on a physical iPad 2 (no iOS device available on this Windows machine);
  tested with an emulated iPad 2 / iOS 9.3.5 user agent in headless Chrome plus an
  ES5-only code check.

---

## 1. Get the IPA

- From the website: open https://swiftdrop.area-directory.workers.dev/SwiftDrop.ipa on the PC
  (or use **Save link as…**). It saves as `SwiftDrop.ipa`.
- Or from the GitHub release page / Actions artifact (`SwiftDrop-ipa` → unzip → `SwiftDrop.ipa`).
- Verify the download (optional):

```powershell
Get-FileHash .\SwiftDrop.ipa -Algorithm SHA256
Get-Content .\SwiftDrop.ipa.sha256
```

Both hashes must match. Current version 1.0.0 SHA-256:
`ceb4d1a19d340774b7ed34a544a6c190e20b9974f57af6ee373fcdaf8f2fdfa7`
(also at https://swiftdrop.area-directory.workers.dev/SwiftDrop.ipa.sha256 and on the
release page).

---

## 2. Sign + install with Sideloadly (Windows or Mac — recommended)

You need: an iPad/iPhone with iOS 14.3+, a USB cable (or Wi-Fi sync), a PC, and a
free Apple ID.

### Install the tools
1. Download **Sideloadly** from <https://sideloadly.io/> and install it.
2. Install **iTunes for Windows** from Apple's direct download
   (<https://www.apple.com/itunes/download/win64>) — use the Apple installer, **not**
   the Microsoft Store version. Sideloadly needs Apple's device drivers. Restart the PC
   after installing.

### Prepare the iPad
1. Connect the iPad by USB, unlock it, tap **Trust This Computer** and enter the passcode.
2. On iPadOS 16 and newer, turn on **Developer Mode**:
   **Settings → Privacy & Security → Developer Mode → On → Restart**, then confirm
   after the restart. (The switch only appears after the device has been connected to
   a Mac or a signing tool once — if you don't see it yet, finish the Sideloadly
   install first, then enable it and retry.)

### Sign and install
1. Open **Sideloadly**. Your iPad should appear in the **iDevice** dropdown.
2. Drag `SwiftDrop.ipa` into the **IPA** box.
3. Enter your **Apple ID** in the Apple account field.
4. Leave the bundle ID as it is (`com.mhdhamduuu.swiftdrop`). Changing it creates a
   second app and loses saved settings (like the Auto-save preference).
5. Click **Start**.
6. Enter your Apple ID password. If two-factor authentication is on, approve the
   sign-in and type the 6-digit code (Sideloadly may ask for an app-specific password
   from <https://appleid.apple.com> → Sign-In and Security → App-Specific Passwords).
7. Wait for **Done**. SwiftDrop appears on the Home Screen.

### Trust the developer (first launch only)
**Settings → General → VPN & Device Management → Developer App → your Apple ID → Trust → Trust.**
Then open SwiftDrop and allow **Local Network** when asked (needed for direct Wi-Fi
transfer between the iPad and the other device).

### The 7-day limit
A free Apple ID signs apps for **7 days**. After that the app stops opening —
reconnect to the PC and run Sideloadly again with the same Apple ID and the same
`SwiftDrop.ipa`; your settings stay because the bundle ID didn't change.

A paid Apple Developer account ($99/year) signs for a full year and removes the
3-app limit.

---

## 3. AltStore (automatic renewal while your PC is on the same Wi-Fi)

1. Install **iTunes** and **iCloud for Windows** from Apple's website (not the
   Microsoft Store).
2. Download **AltServer** from <https://altstore.io/>, run it, connect the iPad,
   trust the computer, then use the AltServer tray icon → **Install AltStore → your
   iPad** and enter your Apple ID.
3. On the iPad: trust the developer in **Settings → General → VPN & Device
   Management**, enable **Developer Mode** if your iPadOS asks for it.
4. Open **AltStore → My Apps → +** and choose `SwiftDrop.ipa` (copy it to the iPad's
   Files app first, or send it with AirDrop).
5. Keep AltServer running; AltStore refreshes the 7-day signature in the background.

Free-account limits still apply (7 days, 3 apps) — AltStore just renews automatically.

---

## 4. What works in the app (and what is different from Safari)

| Thing | How it works on iPad |
|---|---|
| Create / join a session | Same 6-letter code as the website. The keyboard opens on tapping **Join with a code** and closes when you tap Connect. |
| Sending photos / videos / files | **Photos & videos**, **Any files** are real tap targets — they open the iOS photo picker / Files picker directly. |
| Receiving | Tap **Save** → the iOS **share sheet** opens → *Save Image* / *Save Video* (Photos) or *Save to Files*, AirDrop, etc. **Save all** queues every file's share sheet one after another. |
| Viewing | Tap **View** → full-screen in-app preview (photo or video with controls, `playsinline`). No pop-up windows, no lost page. |
| Auto-save | Sends every received file straight to the share sheet — leave it off unless you want to choose a destination each time. |
| Leaving mid-transfer | Shows a native confirmation dialog. |
| No internet / server down | Native "Can't reach SwiftDrop" screen with a **Try again** button. |
| External links | Open in Safari. |
| Text notes | Same as the website. |

Honest limits (same as the web app):
- Signaling needs internet (the Cloudflare Worker brokers the handshake). Files
  themselves are peer-to-peer and DTLS-encrypted; nothing is stored on a server.
- Very restrictive networks (some office/hotel Wi-Fi, carrier CGNAT) can block direct
  P2P — there is no TURN relay.
- Keep SwiftDrop in the foreground while transferring; iOS suspends background apps.
- The share sheet is opened by the app for each saved file; very large videos take a
  few extra seconds while the file is handed over to the share sheet.

---

## 5. Build it yourself (no Mac needed)

The repository builds the IPA on a **GitHub Actions macOS runner** with Xcode 16:

```powershell
powershell -ExecutionPolicy Bypass -File tools\build-ipa.ps1
```

or manually on any Mac with Xcode 16 and XcodeGen:

```bash
brew install xcodegen
cd ios && xcodegen generate
xcodebuild -project SwiftDrop.xcodeproj -scheme SwiftDrop -configuration Release \
  -sdk iphoneos -destination 'generic/platform=iOS' -derivedDataPath build \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=NO \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" build
mkdir -p Payload && cp -R build/Build/Products/Release-iphoneos/SwiftDrop.app Payload/
zip -qry SwiftDrop.ipa Payload
```

The workflow checks the bundle before packaging: bundle id
`com.mhdhamduuu.swiftdrop`, `MinimumOSVersion 14.3`, device families `1` and `2`
(iPhone + iPad), `Assets.car` + app icon files present, `arm64` binary.

## 6. Troubleshooting

- **"Untrusted Developer" on launch** → trust your Apple ID in
  Settings → General → VPN & Device Management.
- **App closes instantly on iPadOS 16+** → enable Developer Mode (see above).
- **Installed before, now closes on launch** → the free 7-day certificate expired;
  reinstall with Sideloadly (same bundle ID keeps your settings).
- **"Unable to install" / invalid IPA** → re-download the IPA, check its SHA-256, and
  make sure the iPad is on iOS/iPadOS 14.3 or newer (Settings → General → About).
  On an **iPad 2 / iOS 9** no IPA can be installed: use Relay mode
  (https://swiftdrop.area-directory.workers.dev/relay) in Safari instead.
- **"Couldn't connect" in the app** → both devices on the same Wi-Fi network, and
  allow **Local Network** access for SwiftDrop in Settings → Privacy & Security →
  Local Network. If the Wi-Fi is a guest/office network with client isolation, use a
  phone hotspot or another network.
- **Transfer stops when switching apps** → expected on iOS; keep SwiftDrop in front.
