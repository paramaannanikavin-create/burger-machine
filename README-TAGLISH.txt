BURGER MACHINE CASHIER POS  (v1.0.0)
====================================
Cashier-only POS na PWA para sa Android. Walang customer self-ordering.

WORKFLOW (laging ganito)
------------------------
1. NEW ORDER: Ang cashier ang nagta-tap ng items, nag-aayos ng quantity,
   (optional) customer name at notes, tapos "Confirm Order".
   -> Gagawa ng susunod na order number (#1, #2, #3...) at mase-save sa
      Order Hub bilang UNPAID. Hindi kailangan ng bayad para makagawa ng order.
2. ORDER HUB: Pagka-bayad ng customer, ilagay ng cashier ang CASH RECEIVED
   sa loob ng order card. Agad lalabas ang CHANGE (o REMAINING BALANCE).
   - Halimbawa: Total P122, Cash P130 -> Change P8.00 (PAID)
   - Kulang ang bayad -> "PARTIALLY PAID" + Remaining balance
   - May quick buttons (P50, P100, P200, P500, P1,000, Exact) at "Clear Payment".
   - Quick buttons: "Set amount" (papalitan ang cash) o "Add to amount" (idadagdag).
   - Puwedeng itama anytime: palitan lang ang number o pindutin ang Clear Payment.
   - Hindi awtomatikong "Completed" ang order kahit PAID na. Ikaw ang magpipindot
     ng status: Confirmed / Preparing / Ready / Completed / Cancelled.
3. HISTORY: Dito napupunta ang Completed at Cancelled. May search (order number
   o pangalan ng customer). Nandoon pa rin ang payment details. May "Reopen".
4. MENU & PRICES: Add / edit / remove ng products at categories, palitan ang
   presyo. Ang mga lumang order ay nananatili ang original na pangalan at presyo.
   Ang Sauces ay nagsisimula sa P0.00 - ikaw ang magtatakda ng presyo kung may singil.

DELETE: May "Delete Order" sa bawat order. May confirmation muna.
Ang order number na na-delete ay HINDI na ginagamit ulit.


PAANO I-INSTALL SA ANDROID (Chrome)
-----------------------------------
Kailangan na naka-host ito sa HTTPS (hal. GitHub Pages) - hindi gagana ang
"Install" kapag binuksan lang ang index.html bilang file sa phone.

Link ng GitHub Pages na gagamitin:
   https://paramaannanikavin-create.github.io/burger-machine-pos5/
(Gagana lang ito kapag na-upload mo na ang mga files - tingnan ang "PAANO MAG-HOST".)

1. Buksan ang Chrome sa Android, pumunta sa link sa itaas.
2. Hintayin mag-load nang buo ang app (kailangan ng internet sa FIRST load).
3. Pindutin ang menu na tatlong tuldok (⋮) sa kanang taas.
4. Piliin ang "Install app" (o "Add to Home screen" -> "Install").
5. Pindutin ang "Install". Lalabas ang "BM POS" icon sa home screen.
6. Buksan mula sa icon. Gagana na ito kahit WALANG internet (offline).

Hindi mo kailangang pumili ng icon file sa Android - nasa app na ang icons.

Kung walang "Install app": i-refresh ang page nang isang beses, siguraduhing
Chrome (hindi in-app browser ng Facebook/Messenger) at HTTPS ang link.


PAANO MAG-HOST SA GITHUB PAGES
------------------------------
1. Sa GitHub account mo, buksan o gumawa ng repository na pinangalanang
   "burger-machine-pos5".
2. I-upload ang LAHAT ng files nang NASA ROOT ng repo (hindi sa loob ng folder):
   index.html, app.js, styles.css, manifest.webmanifest, sw.js,
   icon-192.png, icon-512.png, README-TAGLISH.txt
3. Settings -> Pages -> Source: "Deploy from a branch" -> Branch: main, folder: /(root) -> Save.
4. Maghintay ng 1-3 minuto. Buksan ang link sa itaas.
Lahat ng paths sa app ay relative, kaya gumagana ito sa /burger-machine-pos5/.


MAHALAGA: BACKUP
----------------
- Ang data ay naka-save LANG sa phone/browser na ito (IndexedDB). Hindi nawawala
  kapag nag-refresh, nag-close, o nag-reopen ng app.
- Mabubura lang ito kung i-clear mo ang site data / i-uninstall ang Chrome data.
  Kaya mag-"Export backup" sa Menu & Prices nang regular (araw-araw ang mas ligtas)
  at i-save ang file sa Google Drive o ipadala sa sarili mo.
- "Import backup" ay papalitan ang LAHAT ng data - may confirmation at may option
  na mag-download muna ng backup ng kasalukuyang data.
- Ang order numbers ay hindi bumababa kahit mag-import: magpapatuloy sa pinakamataas
  na number na nagamit na.

WALANG SYNC SA DALAWANG PHONE
-----------------------------
Walang online sync ang app na ito. Bawat phone ay may sariling hiwalay na data.
Kapag dalawang phone ang gagamitin, magkakaiba ang order numbers nila. Para
maglipat ng data, gamitin ang Export / Import backup.


PAANO MAG-UPDATE NG APP (para sa developer)
-------------------------------------------
1. Palitan ang files sa GitHub.
2. Sa sw.js, palitan ang CACHE_VERSION (hal. 'v1.0.1'); sa app.js, APP_VERSION.
3. Pagbukas ng cashier, lalabas ang "A new version is ready - Update now".
   Hindi nito binubura ang orders/menu (IndexedDB ay hindi ginagalaw).
   Ang database version ay may migration system; hindi binubura ang lumang database.


ANO ANG NA-TEST (naisagawa sa Chromium desktop, mobile viewport 412x915)
-------------------------------------------------------------------------
Automated browser test (113 checks, lahat pumasa): menu at presyo, add/qty/remove,
totals, unpaid order creation, tuloy-tuloy na order numbers, cash entry sa Order Hub
(P122 / P130 = P8 change), kulang na bayad (PARTIALLY PAID), decimals, quick buttons,
Clear Payment, correction, pag-save ng cash/change/status, status changes, delete na
may confirmation at hindi na-re-reuse ang number, history search, menu edit, historical
prices, persistence pagkatapos i-close at i-reopen ang browser, backup export/import,
offline loading, service-worker update flow, PNG icons, at Chromium installability check
(walang errors).

HINDI PA NA-TEST: totoong Android phone/Chrome install. Ang installability ay
na-check lang gamit ang Chromium (desktop) - hindi pa nasubukan sa totoong Android
device. Hindi rin naka-host ng gumawa ang app sa GitHub Pages; ikaw ang mag-upload.
Walang APK na ginawa - PWA lang ito.
