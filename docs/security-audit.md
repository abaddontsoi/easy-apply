# 函箋 API 安全審查

狀態：文件記載的問題已於 2026-12-06 完成。

審查對象是 `f7f675e`。當時只做防禦向的偵察、用測試證明行為，以及修復方向。沒有寫滲透步驟。下列三項已在程式裡完成，並由現有測試覆蓋。

兩次執行 `npx tsx --test repro/recheck.test.ts`（工作目錄 `/tmp/interrogate-sec-recheck`）輸出相同。隔離與登入相關的現有整合測試在主工作區執行 `npx tsx --test tests/integration/letters.test.ts tests/integration/settings.test.ts tests/integration/resume.test.ts tests/integration/auth.test.ts`，14 項通過。

## Intent

已登入的使用者才能呼叫會讀資料或寫信的 API。模型金鑰留在伺服器。求職信不能收進履歷沒有的事實。登入失敗用同一種回應。十分鐘八次是成功的撰寫，被拒絕的請求不占額度。同一帳號只能讀寫自己的信、履歷與金鑰。

## 偵察

API 都在 `src/app/api`。會碰到模型或金鑰的是 `POST /api/draft` 與 `GET|POST /api/settings`。其餘路由是登入、登出、註冊、信件、履歷、抽文字、關鍵字、JobsDB。全樹沒有 OpenRouter 客戶端。模型主機在 `src/lib/models.ts` 釘成 `https://api.x.ai/v1/chat/completions` 與 Gemini 的 `generativelanguage.googleapis.com`。

`next.config.ts` 對所有路徑加上 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`。JSON 回應帶 `cache-control: private, no-store`。

現有整合測試覆蓋並通過的邊界：未登入不能讀信；列表、讀取、更新、刪除都限已登入使用者；履歷檔與抽出的文字限本人；設定頁存的是遮罩，並用個人金鑰而不是系統金鑰；含空白的金鑰被拒絕。

## Findings

### 模型回應未核對履歷就被存成成稿（已完成，2026-12-06）

已完成：`normalizeModel`（`src/lib/models.ts`）用 `draftIsGrounded` 核對後才以 `mode=model`、空 `notice` 收下；對不上就丟 `bad_response`，路由改存結構草稿。`POST /api/letters`（`src/app/api/letters/route.ts`）對不上就回 400。`keepRevision`（`src/app/api/draft/route.ts`）對不上就改存結構草稿。

當初的輸出：

```text
model_mode=model
model_notice=""
model_letter=I received a Nobel Prize while working at SpaceX in 2019.
resume_mentions_spacex=false
```

樣本履歷沒有這句。當時 `writeWithModel` 以 `mode=model`、空的 `notice` 收下。這打破「只用履歷裡的事實」。

要求是：在 `src/lib/models.ts` 的 `normalizeModel` 收下正文之前，`usedFacts` 的每一條都要能在這次履歷裡找到。對不上就沿用 `bad_response` 路徑，改存結構草稿並寫上 notice。空的 `notice` 只留給已通過這次核對的模型稿。

同一缺口也在 `POST /api/letters`。當時使用者送出的正文會原樣寫入，即使履歷沒有那些句子。重跑 `./node_modules/.bin/tsx --test --test-name-pattern "stores a saved letter" repro/route-facts.test.ts` 的輸出是 `status=200`，存下的信是同一句 SpaceX 與諾貝爾獎，履歷兩項都是 `false`。這條儲存路徑現在先做同樣的核對，對不上就拒絕這次儲存。

沒有模型金鑰時的修訂當時走同一缺口，而且回應標成 `mode=structured`。重跑 `NODE_ENV=test ./node_modules/.bin/tsx --test .audit-repro/absent-fact.test.ts` 時，結構草稿本身的 `letter`、`email`、`usedFacts` 都不含 Kubernetes。帶著 `instruction` 與這句履歷裡沒有的句子再送一次，`fetchCalls` 是 0，`status` 是 200，`mode` 是 `structured`，存下的信是 `I have Kubernetes experience running production clusters.`。`keepRevision` 現在在寫回之前做同樣的核對。對不上就改走結構草稿，不把這次送出的句子標成已核對的稿。

### 登入把未確認帳號和錯誤密碼分成兩種回應（已完成，2026-12-06）

已完成：`src/app/api/auth/login/route.ts` 所有登入失敗都回 401「電郵或密碼不正確。」確認信仍由信箱寄出。

當初的輸出：

```text
unconfirmed_error=請先到信箱按確認連結，再登入。
wrong_password_error=電郵或密碼不正確。
```

兩次都是 401。未登入的呼叫者可以由此知道該電郵已經註冊。分支當時在 `src/app/api/auth/login/route.ts`。

要求是：所有登入失敗都回同一句「電郵或密碼不正確。」不要在密碼尚未被接受時，用另一句話指出帳號存在。

### 被拒絕的撰寫請求占用八次額度（已完成，2026-12-06）

已完成：`src/app/api/draft/route.ts` 先 `parseDraftInput`（以及 `parseRevision`、`parseLetterId`），通過後才 `allowWrite`。解析失敗回 400，不扣額度。八次真正寫成的撰寫之後才是 429。

當初的輸出：

```text
empty_statuses=400,400,400,400,400,400,400,400
ninth_status=429
```

八次空內容都沒有寫出信。第九次完整內容被拒絕。七次已完成的撰寫再加一次被拒絕的正文之後，下一封完整撰寫仍是 `429`，存檔維持 7 列。當時 `allowWrite` 在 `src/app/api/draft/route.ts` 裡位於解析本文之前。

要求是：先完成 `parseDraftInput`。只有這次真的要呼叫模型或寫入結構草稿時才扣額度。解析失敗回 400，不扣。

## Dropped

這一輪三席的回報已併入上面三項。重跑時，金鑰回應沒有完整金鑰，另一位使用者讀不到對方的信、履歷與金鑰。結構草稿本身沒有把職缺裡、履歷沒有的 Kubernetes 寫進信裡。八次真正寫成的撰寫之後第九回 `429`，這是額度本身的行為。
