# AskAsk* (`ask-ask-something`)

[繁體中文](#繁體中文) | [English](#english)

---

## 繁體中文

做 AI Agent（AskHR、AskLegal、AskIT……乜都 Ask 一餐）最煩係咩？次次改完 prompt 或者 RAG，又要人手逐條 Eval 問題 copy & paste 試過晒；想跑多次確認穩定性又會覆蓋舊結果，仲要驚改好 A 題但整死 B 題！

**AskAsk\*** 幫你將成套多輪 Eval 測試、任意 N 次穩定度評估（`pass@N` / `pass^N`）、歷史快照保存與回歸對比、自動批改、除錯同 Regression Test 變成一套 SQLite Single Source of Truth 工作台 + Skill 指令搞掂。

### 先睇效果：實際用起上嚟係點？

**1. 喺對話直接打 `/ask-ask-something`（或者喺 Workbench UI 撳 **Import .xlsx**），掉個 User 畀嘅 Excel 落去：**
> `/ask-ask-something 幫我 import AskLegal_Eval.xlsx，set 好 config 同 rubric，然後並發跑一次 5x baseline！`

**2. 高並發自動跑晒 N 輪重複測試 + 多輪對話 + Gemini LLM-as-a-Judge 逐條批改，全部結果以不可變快照存入 SQLite：**
```text
================================================================================
AskLegal Agent - Concurrent Eval Batch Runner
Endpoint URL: https://ask-legal-service-dev.example.run.app/chat
Suite ID    : legal-core-v1 (11 conversations x 5 runs = 55 evaluations)
Concurrency : 100 parallel worker(s)
LLM Eval    : ENABLED (judge=gemini-2.5-pro)
================================================================================

[1/55] Finished T001 (run 1/5, 3 turn(s)) | Eval: PASS (score=1.0)
...
================================================================================
Completed 55/55 evaluations. Job Snapshot: job_20261130_101500_ab12
Mean Score: 95.5% (±1.8%) | Pass@5: 100.0% (11/11) | Pass^5: 90.9% (10/11) | Flaky: 1
================================================================================
```

**3. 發現邊條 Fail 或者 Flaky？秒速重播嗰個 Turn、檢視每次 Iteration (`R1..RN`)、對比歷史 Run，最後原汁原味寫返入原版 Excel：**
- 淨係重跑第 3 個 Turn（自動重播 Turn 1–2，唔使由頭等）：`run_eval_check(case_ids="T001", turn=3)` 或 CLI `--id T001 --turn 3`
- 任意次數穩定度測試（1x、3x、5x、10x 或自訂任何 `N` 次）：UI 選擇 `Repeat Runs (N)` 或 `--id T011 --runs N`
- **非覆蓋歷史快照 + Pin + Compare Runs**：每次執行自動保留完整快照（預設保留最近 30 個未釘選 Run，Pinned Run 永久豁免清理），可直接喺 UI 打開 **Run History → Compare Runs** 列出所有 Regression 同 Improvement 題目。
- **原格式寫返落 Excel（`Export .xlsx` / `ask-eval-xlsx update-xlsx`）**：保留晒原本所有分頁、字體、框線、合併儲存格同公式，填入指定 Iteration 嘅 `Actual Answers` / `Actual Source` / `Remarks`（亦支援匯出包含全部 `N` 輪嘅 UTF-8-BOM CSV）。

---

### 佢幫到你啲咩？

- **SQLite 集中儲存（零污染 Target Repo）**：所有 Eval Suites、測試個案、Judge Rubric、Endpoint 設定、歷次 Run 快照同 Log 全部安全存喺 `app/agent-service/.data/ask_workbench.db`，**唔會寫任何測試檔入目標 Agent Repository**。
- **Excel 原格式雙向讀寫（Core Backend `ask_workbench.xlsx_codec`）**：純 Python 標準庫讀取 Business User 嘅 `.xlsx`（無論 Header 喺第 1 行定第 2 行、夾雜 UI 測試行定多輪對話都識自動整合），並保留原版範本原格式寫返入 `.xlsx` 或匯出多輪 CSV。
- **高並發任意 N 次 Multi-Run 執行引擎（Core Backend `ask_workbench.eval_runner`）**：預設並發 100 workers 跑多輪對話同 429/5xx 自動重試，精準計算 `Mean ± StdDev`、`Pass@N`、`Pass^N` 同 `Flaky` 個案。
- **Gemini LLM-as-a-Judge 自動批改**：對比 `expected_answer`、`expected_behavior` 同 retrieved sources，自動分 `PASS (1.0)` / `PARTIAL (0.5)` / `FAIL (0.0)` 並寫明原因。
- **Workbench UI + 跨環境管理 (`sbx` / `dev` / `uat` / `prod`)**：內置 AskAsk* Maintainer Agent、多環境 diff (`compare_envs`)、人手安全 Deploy/Promote 閘門、Run History 快照切換同 Compare Runs。

---

### 點樣裝同開始用？

#### 方式一：啟動完整 AskAsk* Workbench（推薦）
參考 [`app/README.md`](app/README.md)，喺 repo 根目錄執行 `./app/dev.sh`（或 `./app/prod.sh`）啟動 FastAPI Backend 同 Next.js Web UI，即可喺瀏覽器使用完整 Eval 儀表板、N-Run 穩定度測試、歷史快照比較同 AI Maintainer。

*(Google Cloud Workbench / VPC-SC 離線環境可透過 `gcs` Git remote + `git-gcs` clone 同同步，詳見 [`app/README.md`](app/README.md#running-on-google-cloud-workbench-standard--vpc-sc--offline)。)*

#### 方式二：作為 Agent Skill 安裝（`npx skills` / `git clone` / 離線 ZIP）
支援 Antigravity、Gemini CLI、Claude Code、Cursor 同 Codex（將統一規範嘅 Eval 工作流概念注入任何 AI Coding Agent）：
```bash
npx skills add git@github.com:p445ccm4/ask-ask-something.git
```
或者直接 `git clone` 當 Antigravity Plugin：
```bash
# GitHub：
git clone git@github.com:p445ccm4/ask-ask-something.git ~/.gemini/config/plugins/ask-ask-something

# Google Cloud Workbench / VPC-SC（透過 git-gcs）：
git clone -o gcs gcs://bkt-vertexai-instance-code-gcp-prj-genai-sbx/michael-chan-genai/git/ask-ask-something ~/.gemini/config/plugins/ask-ask-something
```
*(離線環境可於 GitHub 下載 ZIP 後解壓至 `~/.gemini/config/plugins/ask-ask-something` 或複製 `skills/ask-ask-something/` 到 `~/.agents/skills/ask-ask-something/`。)*

#### Backend CLI 快速指令
於 `app/agent-service/` 目錄下可直接呼叫已遷移至核心後端嘅 CLI：
- `uv run ask-eval-xlsx inspect|import|update-xlsx|export`
- `uv run ask-eval-run --db .data/ask_workbench.db --suite-id <suite_id> --runs <N>`

---

## English

Tired of manually copy-pasting dozens of eval questions after every prompt or RAG tweak — having new runs overwrite past results, hiding LLM flakiness, or silently breaking other questions?

**AskAsk\*** combines an AI Coding Skill (**`/ask-ask-something`**) with a full-stack **Eval & Agent Maintainer Workbench** powered by a core Python backend (`ask-workbench`), SQLite WAL Single Source of Truth storage, arbitrary `N`-run stability testing, non-overwriting run history, and format-preserving Excel round-tripping.

### Example Usage & Outcome

**1. Invoke `/ask-ask-something` in chat (or click Import .xlsx in the Workbench UI):**
> `/ask-ask-something Import AskLegal_Eval.xlsx, configure endpoint & rubric, and run a 5x baseline evaluation.`

**2. Executes N repeated multi-turn runs concurrently with Gemini LLM-as-a-Judge and stores an immutable snapshot in SQLite:**
```text
================================================================================
AskLegal Agent - Concurrent Eval Batch Runner
Endpoint URL: https://ask-legal-service-dev.example.run.app/chat
Suite ID    : legal-core-v1 (11 conversations x 5 runs = 55 evaluations)
Concurrency : 100 parallel worker(s)
LLM Eval    : ENABLED (judge=gemini-2.5-pro)
================================================================================

[1/55] Finished T001 (run 1/5, 3 turn(s)) | Eval: PASS (score=1.0)
...
================================================================================
Completed 55/55 evaluations. Job Snapshot: job_20261130_101500_ab12
Mean Score: 95.5% (±1.8%) | Pass@5: 100.0% (11/11) | Pass^5: 90.9% (10/11) | Flaky: 1
================================================================================
```

**3. Debug fast, inspect per-iteration variance, compare historical runs, and export back to the original `.xlsx`:**
- Replay earlier turns when debugging Turn 3: `run_eval_check(case_ids="T001", turn=3)` or CLI `--id T001 --turn 3`
- Run arbitrary `N` repeats (`1x`, `3x`, `5x`, `10x`, or any custom integer `N >= 1`) without hardcoding limits
- **Immutable History, Pinning & Comparison**: Every run creates a keyed snapshot (`(job_id, run_index, case_id)`). Auto-pruning retains the latest 30 unpinned runs per suite while pinned runs are exempt. Use **Compare Runs** to surface per-case regressions and improvements across any two runs.
- **Format-Preserving Excel Write-Back & Multi-Run CSV**: Writes `Actual Answers`, `Actual Source`, and `Remarks` straight back into a copy of the original `.xlsx` (preserving all sheets, fonts, borders, merges, and formulas), or exports a UTF-8-BOM CSV across all `N` iterations.

---

### What It Can Do

- **SQLite SSOT (Zero Target-Repo Pollution):** All Eval Suites, test cases, rubrics, endpoint configs, historical run snapshots, per-iteration outputs, and logs live centrally in `app/agent-service/.data/ask_workbench.db` — target agent repositories stay 100% clean of test artifacts.
- **Core Backend Excel Codec (`ask_workbench.xlsx_codec` / `ask-eval-xlsx`):** Zero-dependency Python stdlib `.xlsx` parser/writer handles multi-row headers, mixed UI test rows, multi-turn grouping, format-preserving write-back, and multi-run CSV export.
- **Concurrent Arbitrary-N Multi-Turn Runner (`ask_workbench.eval_runner` / `ask-eval-run`):** Concurrent worker pool (default 100) with 429/5xx backoff retries, flattened `(run_index, case_id)` scheduling, `Mean ± StdDev`, `Pass@N`, `Pass^N`, and flaky case detection.
- **Automated Gemini LLM-as-a-Judge:** Evaluates `behavior_check` and `answer_check` against `expected_answer`, `expected_behavior`, and retrieved sources (`PASS=1.0`, `PARTIAL=0.5`, `FAIL=0.0`).
- **Full-Stack Maintainer Workbench (`app/`):** Multi-environment (`sbx`, `dev`, `uat`, `prod`) workspace switcher, inline Maintainer Agent with `ask_before_fix` / sandboxed execution modes, `compare_envs`, human-only deploy gates, Run History snapshot viewer, and Run Comparison.

---

### How to Install & Use

#### Option 1: Launch the Full AskAsk* Workbench (Recommended)
See [`app/README.md`](app/README.md) and run `./app/dev.sh` (or `./app/prod.sh`) from the repo root to start the FastAPI backend and Next.js Web UI.

*(For Google Cloud Workbench / VPC-SC environments, clone and sync via the `gcs` Git remote with `git-gcs` — see [`app/README.md`](app/README.md#running-on-google-cloud-workbench-standard--vpc-sc--offline).)*

#### Option 2: Install the Conceptual Skill (`npx skills` / `git clone` / ZIP)
Works with Antigravity, Gemini CLI, Claude Code, Cursor, and Codex:
```bash
npx skills add git@github.com:p445ccm4/ask-ask-something.git
```
Or install as an Antigravity Plugin:
```bash
# GitHub:
git clone git@github.com:p445ccm4/ask-ask-something.git ~/.gemini/config/plugins/ask-ask-something

# Google Cloud Workbench / VPC-SC (via git-gcs):
git clone -o gcs gcs://bkt-vertexai-instance-code-gcp-prj-genai-sbx/michael-chan-genai/git/ask-ask-something ~/.gemini/config/plugins/ask-ask-something
```
*(Offline ZIP users: download from GitHub and extract into `~/.gemini/config/plugins/ask-ask-something`, or copy `skills/ask-ask-something/` into `~/.agents/skills/ask-ask-something/`.)*

#### Backend CLI Entrypoints (`app/agent-service`)
- `uv run ask-eval-xlsx inspect|import|update-xlsx|export`
- `uv run ask-eval-run --db .data/ask_workbench.db --suite-id <suite_id> --runs <N>`
