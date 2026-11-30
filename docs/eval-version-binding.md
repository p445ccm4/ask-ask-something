# AskAsk* — Eval 與線上版本綁定（設計構思）

> 狀態：Proposed  
> 範圍：AskAsk* Workbench（`ask-ask-something`）產品與實作方向  
> 日期：2026-11-30

本文記錄「是否擴充 Git/IDE、如何把 Eval 結果綁到可追溯版本、Local vs Cloud Run、以及 UI/UX」的產品結論，作為後續實作依據。

---

## 1. 產品邊界

### 1.1 AskAsk* 是什麼

AskAsk* 是 **AI Agent 的 Eval / 穩定度 / 回歸工作台**，外加 Maintainer Agent 與 human-only Deploy/Promote 閘門。核心 JTBD：

> 跑準、找 flaky、證明沒回歸、安全 promote，並把結果留在 SQLite SSOT（不污染 target repo）。

### 1.2 不做成什麼

| 不做 | 原因 |
| :--- | :--- |
| 完整 IDE（檔案樹、多檔編輯器、LSP） | 競品已是 Cursor / VS Code；會稀釋 Eval 定位 |
| 通用 Git 產品線（branch / rebase / PR review UI） | 維護成本高，非核心 JTBD |
| 每個 commit 永久全量存 raw eval | 空間與噪音問題；應以 pin + prune 管理 |

### 1.3 Git 在產品中的角色

Git **只服務 Eval 閉環的可追溯與放行**，不是獨立功能產品線。

已有且應保留／加深：

- `GitDeployModal`：inspect / compare_envs / human-only deploy
- Run snapshot 上的版本中繼資料（今日為本機 `git_sha`；未來改為「被測目標」的 version identity）
- Deploy 前回歸閘門（baseline / `pass^N` / flaky / regression 清單）

優先順序：

> **Eval 深度 > Deploy 閘門 > 輕量版本可觀測性 ≫ IDE 表面積**

---

## 2. 版本身份模型（單一語意，兩種解析來源）

每次 Eval run 只維護 **一套 target identity**。誰在回答 API，就以誰的版本為準。

| 欄位 | 語意 |
| :--- | :--- |
| `target_kind` | `local` \| `cloud_run` |
| `version_sha` | 真正被測的程式版本（commit SHA；Cloud Run 無 label 時可退而求 image digest 的穩定表示） |
| `version_ref` | 補充：local 的 dirty flag；Cloud Run 的 `revision_name` / `image_digest` |
| `endpoint` | 本次實際打到的 URL |
| `local_git_sha`（可選） | 本機 workspace HEAD，僅作對照，**不是** Cloud Run 結果的正式版本 |

### 2.1 Local repo

- `version_sha = git rev-parse HEAD`（或 short SHA）
- Working tree dirty → 標記 `dirty=true`（或 UI 顯示 `sha · dirty`）
- Dirty 的 local run **不可當正式 baseline / promote 依據**

### 2.2 Cloud Run（各 env 正式 endpoint）

- Eval 打的是 suite/env 設定的 HTTP endpoint（`*.run.app`）
- **正式** `version_sha` 來自 **當下 serving revision** 的 commit label（或 image digest / revision name），**不是**本機 `HEAD`
- 本機 `git rev-parse HEAD` 在 Cloud Run eval 場景僅可作對照；不一致時 UI 提示 `local HEAD ≠ deployed`

### 2.3 重要限制

推上 Cloud Run 後：

| 意圖 | 是否可行 |
| :--- | :--- |
| 測 **現正 serving** 的服務並標記版本 | ✅ |
| 只選一個舊 commit、不改部署就測 | ❌（主 URL 只打到有流量的 revision） |
| 測指定舊 revision | ⚠️ 需 traffic tag URL，或 redeploy 該版本 |

正確流程：

> `deploy/promote → 確認 serving revision/SHA → 跑 eval → run 掛上 deployed identity`

---

## 3. Endpoint 設定：不要 per-env 雙 URL

### 3.1 現況

每個環境（`sbx` / `dev` / `uat` / `prod`）的正式 `endpoint` 填的是 Cloud Run API URL。這應繼續作為該 env 的 **SSOT 正式目標**。

### 3.2 不建議

在每個環境再加一個必填／常駐的 `local_endpoint`：

- 語意混亂（哪個才算「這個 env」）
- 實務上通常只有一個 localhost process，不是四環境各一
- 污染正式 config

### 3.3 建議

1. **Env / suite `endpoint`**：維持 Cloud Run  
2. **Run 時** `endpoint_override` 或 `target_mode: cloud | local`  
   - `cloud` → 正式 endpoint + resolve Cloud Run revision  
   - `local` → override URL（如 `http://127.0.0.1:8080/chat`）+ local commit  
3. **可選**：專案級 `default_local_endpoint`（僅預填，不是 env 正式欄位）

---

## 4. Cloud Run：查版本與打舊版

### 4.1 查詢（P0 需要）

```bash
gcloud run revisions list --service=SERVICE --region=REGION

gcloud run services describe SERVICE --region=REGION \
  --format='yaml(status.traffic,status.latestReadyRevisionName)'

gcloud run revisions describe REVISION --region=REGION \
  --format='yaml(status.imageDigest,metadata.labels,metadata.annotations)'
```

對應 Admin API：`run.googleapis.com`（Services / Revisions）。AskAsk* 既有 `gcloud-id-token` / ADC 路徑，可擴成 resolve helper。

### 4.2 直接呼叫歷史 revision

| 方式 | 結果 |
| :--- | :--- |
| 主服務 URL | 只打到目前有流量 % 的 revision |
| 為 revision 加 **traffic tag**，打 `https://TAG---service-….run.app` | ✅ 即使 0% 流量也可打（revision 仍存在） |
| Revision 已被 GC（約最多保留 ~1000） | ❌ 需 redeploy |

P1「測上一版 / 指定 revision」：用 `--update-tags` 加 tag（不改流量 %）→ eval 打 tag URL → 跑完可清 tag。需 `run.services.update`，建議 human-only。

### 4.3 部署側配合

CI / deploy 應寫入 revision metadata，例如：

```bash
gcloud run deploy SERVICE --image=... \
  --update-labels=commit-sha=$SHORT_SHA
```

否則 AskAsk* 只能穩定拿到 `revision_name` + `image_digest`，SHA 需另約定。

---

## 5. 資料與儲存

### 5.1 `eval_runs` 建議擴充

在既有 `git_sha` 之上（或演進為）：

- `target_kind`（`local` | `cloud_run`）
- `version_sha`（正式被測版本）
- `deployed_revision` / `image_digest`（cloud 時）
- `dirty`（local 時）
- `local_git_sha`（可選對照）
- 實際使用的 `endpoint`（含 override）

Suite **不要**因 commit 複製；同一 suite，run 掛版本標籤即可。

### 5.2 空間成本

空間幾乎全在 `result_json` + `eval_run_logs`，不在 SHA 欄位。

粗估量級（視答案長度／多輪／sources）：

- 每筆 case×run_index：約 2–20 KB
- 例：50 cases × 5 runs ≈ 數 MB／job；× 預設保留約 30 unpinned runs ≈ **數十～低百 MB／suite**（多數偏左）

會變貴的情況：高 N、大量 pin、每 commit 永久全量 raw、過吵且未級聯清理的 logs。

策略：

- Hot：完整 raw（近 N 次 / pinned）
- Cold（可選後續）：只留 summary + version identity；細節可重跑

**結論：** 做 commit／revision 查詢與對比，空間成本通常可接受；不要無限保留每個 commit 的全文結果。

---

## 6. UI/UX

### 6.1 原則

> **Settings 只保留正式 Cloud Run endpoint；「打本機」只出現在 Run 當下；History 用同一種 version chip 標來源。**

### 6.2 Project / Suite Config

- 每 env 仍一個 **Endpoint（Cloud Run）**
- 可選專案 Advanced：`Default local override` + 說明「僅 Run 選 Local 時預填」
- **不要**在 SBX/DEV/UAT/PROD 各加一欄 Local URL

### 6.3 Run Eval 控制列（主要決策點）

在現有 Run Test / N-runs 旁：

```text
Target:  [ Cloud Run ● ]  [ Local ]
```

| Cloud Run（預設） | Local |
| :--- | :--- |
| 副標：`rev … · sha …`（resolve 後） | 展開 URL 輸入，預填 default local |
| 以線上版本為準 | Dirty → 黃字警告不可當正式 baseline |

切 env 或離開頁面時，reset 回 Cloud Run。  
Deploy 後的「跑回歸」CTA 固定走 Cloud，不帶 local override。

P1 可再加「Against revision…」（traffic tag）；第一版不做。

### 6.4 Run History / Compare

每筆 run 統一 **Version chip**：

- `☁ Cloud · 1a2b3c4`（tooltip：revision / digest）
- `💻 Local · 1a2b3c4`（dirty 則加 `· dirty`）
- 可選灰字：`local HEAD ≠ deployed`

Compare 的 base/target 旁顯示同一 chip；表格結構不變。  
Pin / Promote 閘門：優先／僅允許 **Cloud + 非 dirty 的 deployed_sha**。

### 6.5 Header

維持 `SBX | DEV | UAT | PROD`，不做第二層 Local/Cloud 導航。  
可加一行只讀摘要，例如：

- Cloud：`DEV serving · sha … · rev …`
- Local：`Target: Local · http://127.0.0.1:8080 · sha … dirty`

### 6.6 刻意不做的 UX

- Env tab 下再切 Local/Cloud 雙層導航
- Suite Settings 並排兩個必填 endpoint
- 強制每次同時選 commit + revision

---

## 7. 分期落地

### P0（應做）

1. Project/env 或 suite 增加 Cloud Run 定位：`gcp_project` / `region` / `service_name`（endpoint 仍作呼叫 URL）
2. `run_eval` 開始前 resolve serving identity；寫入 `eval_runs`
3. Run 列：`Target: Cloud Run | Local` + `endpoint_override`
4. History / Compare：version chip
5. 部署 pipeline 寫入 `commit-sha` label

### P1（可選）

1. 對指定 revision `--update-tags` + tag URL eval
2. Cold storage：舊 run 只留 summary
3. Deploy 閘門強制對齊 baseline `version_sha`

### Won’t do（明確不做）

- 完整 IDE / 通用 Git UI
- Per-env 雙 endpoint 為預設模型
- 每 commit 自動全量 eval 且永久保留

---

## 8. 一句話總結

AskAsk* 繼續當 **評測與放行系統**。  
版本綁定 = **這次 eval 打到哪個 endpoint 上的哪個 `version_sha`**；Local 用 commit hash，Cloud Run 用 deployed commit（輔以 revision）。  
Config 認 Cloud；Run 列切 Local；History 用統一 chip——兩種情況兼顧，但不拆成兩套工作台。
