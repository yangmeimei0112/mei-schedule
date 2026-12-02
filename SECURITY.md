# 資安政策與弱點通報指南 (Security Policy)

咩時光 (MeiSchedule) 為咩創意工作室（Mei Creative Studio）旗下跨平台智慧排程系統，高度重視使用者個人資料、共享日曆權限與憑證安全。

## 支援維護版本

| 版本 | 資安修補支援狀態 |
| :--- | :--- |
| `1.6.x`（現行主線） | 完整支援 |
| `< 1.6.0` | 不再支援，請升級至最新版本 |

## 弱點通報方式

若您發現任何資安弱點、權限繞過、跨站腳本（XSS）、資料隔離異常或機密外洩風險，**請勿於公開 GitHub Issue 揭露細節**，請透過以下管道私密回報：

1. **GitHub Security Advisories（推薦）**：請於本倉庫 `Security` 分頁點擊「Report a vulnerability」提交私密通報。
2. **回報建議檢附資訊**：
   - 受影響端點、功能模組或裝置環境（Web / PWA / Electron / Capacitor）
   - 最小可重現步驟（請避免使用他人真實帳號或敏感個資）
   - 預期影響範圍與初步修補建議（選填）

## 回應與處置時程目標

- **初步確認收到**：3 個工作天內回覆確認。
- **高風險（P0／P1）弱點評估與止血**：確認後 7 個工作天內提供修補或緩解措施。
- **修補公開致謝**：確認修補部署上線後，依通報者意願公開致謝。

## 現行核心資安防護架構摘要

- **零前端機密與強制 RLS 隔離**：前端僅使用公開 `anon` 客戶端金鑰，全數雲端資料表均啟用 `ENABLE` 與 `FORCE ROW LEVEL SECURITY`，並撤銷 `anon` 直接讀寫權限。
- **邀請碼防暴力列舉與最小權限**：共享日曆邀請碼採用密碼學安全亂數（CSPRNG 8 碼）、具備期限與擁有者輪替機制，連續錯誤達門檻即鎖定（`P0429`），新加入成員預設為 `viewer`（僅檢視）。
- **嚴格內容安全政策（CSP）**：`script-src 'self'` 徹底移除 `'unsafe-inline'`，限定自家 Supabase 專案網域與合法外接音訊 API，並啟用 HSTS、COOP、`object-src 'none'` 與 `upgrade-insecure-requests`。
- **桌面端隔離**：Electron 全面啟用 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，並限制外部導覽、新視窗與 WebView 掛載。
- **自動化資安卡控**：GitHub Actions 常駐 Gitleaks 機密掃描、`npm audit`、CodeQL SAST、Semgrep SAST、SQL FORCE RLS 檢核與排程 OWASP ZAP DAST。
