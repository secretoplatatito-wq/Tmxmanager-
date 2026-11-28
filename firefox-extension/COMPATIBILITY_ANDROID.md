# Firefox for Android Compatibility Report — TMX TikTok HQ Bridge

- **Target Runtime**: Firefox for Android 142.0+ (`gecko_android.strict_min_version: "142.0"`)
- **Manifest Version**: Manifest V3 (`manifest_version: 3`) using `background.scripts` (`type: "module"`) and `data_collection_permissions.required: ["none"]` for reliable Android event-page support and AMO compliance.
- **API Verification**:
  - `browser.storage.local`: Supported on Firefox Android 142+.
  - `browser.tabs.query` / `browser.tabs.sendMessage`: Supported for active tab with `activeTab` and `https://*.tiktok.com/*` host permission.
  - Web Crypto (`crypto.subtle.digest('SHA-256', ...)`): Supported in extension popup context on Android GeckoView.
  - `File.slice()` + binary `DataView` header inspection: Supported without loading multi-GB files completely into RAM.
- **Platform Constraints**:
  - **Sideloading**: Standard Firefox Release from Google Play enforces AMO add-on signing. Unsigned `.xpi` sideloading requires **Firefox Nightly**, **Fennec**, or signing via Mozilla AMO (`web-ext sign`).
  - **Popup Viewport**: On Android, `default_popup` opens in a full extension sheet/tab rather than a 400px popover; `popup.css` uses responsive fluid sizing up to `520px`.
  - **Desktop Mode**: TikTok Web Studio upload UI renders most reliably on Android when Firefox "Desktop site" is enabled.
