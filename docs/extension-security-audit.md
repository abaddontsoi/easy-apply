# 函箋擴充功能轉換安全審查

狀態：文件記載的問題已於 2026-12-06 完成。

範圍是 Antigravity 把函箋改成 Chrome 擴充功能時，已經寫進工作區的登入、session、CORS 與擴充功能客戶端。這份記錄用實際執行證明過的問題。沒有寫滲透步驟。

同一棵樹上較早的 API 問題記在 `docs/security-audit.md`（模型稿未核對履歷就入庫、登入把未確認帳號和錯誤密碼分成兩種回應、被拒絕的撰寫占用八次額度）。這三項已於 2026-12-06 在 API 審查文件標成完成。

## Intent

擴充功能要能帶自己的 session 呼叫 API。Token 只出現在擴充功能客戶端的登入或註冊回應。匿名請求不能看出伺服器有沒有模型金鑰。跨域回應只開放給這份擴充功能，不把使用者的 cookie session 交給其他來源。

## Findings

### 未設定 Supabase 時，匿名 session 露出模型金鑰（已完成，2026-12-06）

已完成：`src/app/api/auth/session/route.ts` 未設定時只回 `configured` / `authenticated` / `issues`，不再呼叫 `providerStatus()`。`isExtensionOrigin`（`src/lib/http.ts`）只接受釘選的 extension id，或符合 `/^[a-p]{32}$/` 的 `CHROME_EXTENSION_ID`。`src/middleware.ts` 的擴充功能 CORS 不設 `Access-Control-Allow-Credentials`。

曾證實：`GET /api/auth/session` 在未設定時回 `providers.grok`，且任意 `chrome-extension://`（32 個 `a`–`p`）都會拿到 `Access-Control-Allow-Origin`。

第 19 次 wake 後重跑：

```text
NODE_PATH=/Users/abaddon/easy-apply/node_modules npx tsx --tsconfig tsconfig.json /tmp/ext-probe2.ts
npx tsx --test src/lib/http.test.ts tests/integration/auth.test.ts
```

輸出：

```text
unconfigured_session={"configured":false,"authenticated":false,"hasKey":false}
allow_credentials=
allow_origin=null
```

部署時應以環境變數對齊實際上架 id。

### 擴充 `api-bridge` 同一請求連續兩次 POST refresh（已完成，2026-12-06）

已完成：`src/extension/api-bridge.ts` 若已 proactive refresh 且回應仍 401，改為 `clearAuthTokens()`，不再第二次 refresh。

曾證實 proactive refresh 後若仍 401 會再 POST refresh 一次（`refreshPosts === 2`）。同一探針現為 `refreshPosts === 1`（探針仍寫在 `/tmp/ext-bridge-double.test.ts`，預期需與現行行為一致）。

### 連字號把職稱切開，職缺說明變成網址（已完成，2026-12-06）

已完成：`splitJobTitle`（`src/extension/tab-capture.ts`）與 `roleFromTabTitle`（`src/extension/background.ts`）不再把連字號 `-` 當成分隔。`Senior Engineer - Platform | Acme` 仍可依 `|` 分開公司。連字號後面的網址不會被拆成公司或職缺說明。

### `sidePanel.open` 拒絕時沒有退回書桌（已完成，2026-12-06）

已完成：`sendSelectionToWritingSurface`（`src/extension/background.ts`）。`chrome.sidePanel.open` 存在但拒絕時改開完整書桌，並把選取的職缺交給該分頁。

### 側欄先拿走要交給完整書桌的職缺（已完成，2026-12-06）

已完成：`stageFullDeskJob` / `takeDeskHandoff`（`src/extension/storage.ts`）。側欄寫入交接鍵，`takeCapturedJob` 只讀收件匣。新開的書桌分頁在 `src/extension/desk-app.tsx` 掛載時讀取交接的職缺。

## 客戶端完整性

### `desk` + `selected-job` 的 microtask clear 競態（已完成，2026-12-06）

已完成：`src/components/desk.tsx` 改為同步 `consumeSelectedJob()`（取出後立刻清除）。

舊行為是 `queueMicrotask(() => clearSelectedJob())`：連續兩次 `storeSelectedJob` 後，較早的延遲清除會清掉較新的 pending。

重跑：

```text
NODE_PATH=/Users/abaddon/easy-apply/node_modules npx tsx --tsconfig tsconfig.json --test /tmp/ext-consume-selected.test.ts
```

連續套用 RoleA、RoleB 後，兩次都進 `applied`，其後 `peekSelectedJob()` 與再一次 `consumeSelectedJob()` 都是 `null`。較早的取出不會清掉尚未套用的較新職缺。

### 並行 `takeCapturedJob` 可各得一份相同職缺（已完成，2026-12-06）

已完成：`takeCapturedJob`（`src/extension/storage.ts`）有 in-flight 鎖：第二個並行呼叫等到第一次結束後回 `null`。`src/extension/tab-capture.test.ts` 斷言 `Promise.all` 的第二個結果是 `null`，該測試通過。

### `navigation-shim` 非白名單 `href` 一律回首頁

`navigateHash("https://evil.example/phish")` 會讓 hash 變成 `#/`，無法在擴充殼內開外部 URL。這降低假連結導向外站的可及性風險，但支援／文件連結也無法開啟。屬產品行為，未列入上列安全 Findings。

## 這輪確認仍成立的邊界

沒有 `x-extension-client: 1` 的登入回應不含 refresh token。有這個標頭時才有。`https://evil.example` 沒有跨域許可。CORS 沒有打開 `Access-Control-Allow-Credentials`。擴充功能儲存伺服器網址時，非 loopback 的 `http` 會被拒絕；使用者改網址後會清掉既有 token。

## Dropped

`normalizeServerOrigin` 不接受非 loopback 的 `http://`；沒有證實「改 origin 把 token 送到任意 HTTP」這類竄改。`parseJobsdbDom` 的 synthetic `job/1` 只在 host 已是 `hk.jobsdb.com` / `th.jobsdb.com` 時才用，沒有證實非 JobsDB 網域繞過。並行兩個 bridged `/api/*` 只會觸發一次 refresh（`refreshOnce` 並行去重有效）。`/api/auth/refresh` 對持有 refresh token 的呼叫者回新的 session 是路由本來的工作。

擴充轉換批次審查（含 [擴充功能批次審查](0378bd36-d057-4ff4-8ecd-c722bf41bf5d)）曾用 repo 內暫存 `interrogate-*.test.ts` 證明；檔案已刪。若要重跑，可用上文 `/tmp/ext-*.test.ts` 探針或依行為重做。
