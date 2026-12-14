# 咩時光 (MeiSchedule) — 全站檔案分類標準與 AI 代理檢索索引

> **文件定位**：本文件為 AI 代理與開發者進行「咩時光 (MeiSchedule)」跨五端排程系統檔案定位、修改路由與目錄整潔維護之唯一權威索引（Single Source of Truth）。

---

## 一、全站標準目錄分類架構 (Directory Taxonomy)

```text
mei-schedule/
├── .env.example                           # Supabase 雲端連線範本（不含機密金鑰）
├── .gitleaks.toml                         # Gitleaks 機密掃描規則（延伸預設規則，僅白名單公開 Supabase anon key）
├── .gitignore                             # Git 忽略規則（排除 node_modules、dist、.agents、原生編譯產物）
├── .github/
│   ├── dependabot.yml                     # npm 與 GitHub Actions 每週自動安全更新設定
│   └── workflows/
│       ├── ci-and-release.yml             # 五端自動化 CI 驗證與 Win/Mac/Android/iOS 打包發布管線（最小權限）
│       └── security.yml                   # DevSecOps 資安卡控（Gitleaks / npm audit / RLS Guard / CodeQL / Semgrep / ZAP）
├── AGENTS.md                              # 工作區最高工程規範（承襲咩創意工作室六大鐵律）
├── README.md                              # 專案總覽與快速啟動指南
├── SECURITY.md                            # 資安弱點通報政策與核心防禦架構摘要
├── index.html                             # 入口 HTML（掛載外部 /boot.js、PWA Manifest、字體與 mei-dock.js）
├── package.json                           # 依賴宣告與建置／測試／Electron 檢核腳本
├── package-lock.json                      # 鎖定依賴樹
├── tsconfig.json                          # 前端嚴格 TypeScript 設定
├── tsconfig.electron.json                 # Electron 主程式 CommonJS 編譯設定
├── vite.config.ts                         # Vite 6 + Vitest 3 設定
├── tailwind.config.ts                     # Tailwind CSS 主題色票與字體設定
├── postcss.config.js                      # PostCSS 管線設定
├── vercel.json                            # Vercel 嚴格安全標頭（無 unsafe-inline CSP / HSTS / COOP）與 SPA 重寫
├── capacitor.config.ts                    # Capacitor 6 (iOS / Android) 原生封裝配置
├── electron-builder.yml                   # macOS (.dmg) 與 Windows (.exe) 桌面封裝配置
├── docs/
│   ├── FILE_TAXONOMY_AND_INDEX.md         # 全站檔案分類標準與 AI 代理檢索索引（本文件）
│   └── CROSS_PLATFORM_DEPLOY_GUIDE.md     # 五端部署、簽章打包與 Supabase 資料庫遷移手冊
├── supabase/
│   ├── mei_schedule_migrations.sql                  # 7 張獨立 mei_schedule_* 資料表、FORCE RLS 與 Realtime 遷移腳本
│   ├── mei_schedule_security_hardening.sql          # 邀請碼速率限制/期限/CSPRNG 輪替/viewer 預設、稽核表與每小時告警檢視
│   └── mei_schedule_shared_and_cleanup_migration.sql # 共享群組邀請碼升級、擁有者成員觸發器、viewer 留言 RLS 與舊範例零遺失清理遷移
├── electron/
│   ├── main.ts                            # 主視窗、系統匣 (#/tray)、hardenWebContents 導覽/新窗/權限防護與原生通知
│   └── preload.ts                         # 安全隔離 contextBridge API (window.MeiDesktop)
├── public/
│   ├── boot.js                            # 外部化無閃爍主題啟動腳本（配合嚴格 script-src 'self' CSP）
│   ├── favicon.svg                        # 咩時光專屬品牌向量圖示 (Time Blocks 日曆時間塊)
│   ├── pwa-maskable.svg                   # PWA 自適應遮罩向量圖示
│   ├── pwa-192.png                        # Android WebAPK / iOS 192x192 標準光柵圖示
│   ├── pwa-512.png                        # Android WebAPK 512x512 高解析度啟動圖示
│   ├── pwa-maskable-512.png               # Android Adaptive Icon 512x512 滿版遮罩圖示
│   ├── manifest.webmanifest               # 標準 Web App Manifest（支援自動更新安裝）
│   ├── sw.js                              # 離線優先 Service Worker 與通知點擊跳轉導向 (notificationclick)
│   ├── robots.txt                         # 爬蟲存取政策
│   └── sdk/mei-dock.js                    # 咩創意工作室返回大廳膠囊與跨專案 SSO SDK
├── scripts/
│   └── verify-schedule.mjs                # 靜態規範、Zero Emoji、全表 FORCE RLS、嚴格 CSP 與五端設定自動檢驗腳本
└── src/
    ├── main.tsx                           # React 入口與生產環境 PWA Service Worker 註冊
    ├── App.tsx                            # 全站協調器、全域鍵盤快捷鍵、#/tray 路由、通知中心與 Toast 控制
    ├── types/schedule.ts                  # 全域領域模型與凍結型別合約
    ├── styles/index.css                   # 三套視覺風格 x 亮深雙模式、字體系統與四大比例 dvh 響應式樣式
    ├── data/seedData.ts                   # 8 種語意色票、日曆組、主題資訊、預設通知規則正規化與零範例潔淨初始化工廠
    ├── store/                             # 全域狀態與隔離上下文（useScheduleStore.tsx、FocusSessionContext.tsx、NotificationCenterContext.tsx）
    ├── services/                          # 核心業務與純前端演算法層（含 notificationScheduler.ts、notificationBridge.ts）
    ├── hooks/                             # 共用互動 Hook（例如行程快速移除與重複範圍決策 useEventQuickDelete.ts）
    ├── utils/                             # 純 GPU 微互動動效原語（uiMomentsMotion.ts）與側頁滑動收合／邊緣開啟手勢引擎（useDrawerSwipeGesture.ts）
    ├── components/                        # UI 元件層（五大視角、三分頁設定中心、通知面板／通知中心／提醒橫幅、UI Moments 原語、認證與桌面迷你窗）
    └── __tests__/                         # 自動化單元、整合、雙時區通知系統（notificationSystem.test.tsx）與跨平台規格測試套件
```

---

## 二、AI 代理任務導向快速檢索表 (Task-to-File Quick Lookup Matrix)

| 修改需求／功能領域 | 首要目標檔案 (Primary Files) | 關聯驗證測試 (Verification Tests) |
| :--- | :--- | :--- |
| **中英文自然語言快速輸入** | `src/services/naturalLanguageParser.ts`<br>`src/components/QuickCaptureBar.tsx` | `src/__tests__/naturalLanguageParser.test.ts` |
| **彈性重複規則與系列編輯** | `src/services/recurrenceEngine.ts`<br>`src/components/EventDetailDrawer.tsx` | `src/__tests__/recurrenceEngine.test.ts` |
| **智慧排程、衝突偵測與預覽重排 (Diff)** | `src/services/smartScheduler.ts`<br>`src/components/SmartRescheduleDrawer.tsx` | `src/__tests__/smartScheduler.test.ts` |
| **RFC 5545 `.ics` 互通與 Google 日曆連動** | `src/services/icsService.ts`<br>`src/components/CalendarSyncModal.tsx` | `src/__tests__/icsService.test.ts` |
| **跨五端通知排程引擎、雙模式測試健檢、應用內提醒橫幅與通知中心** | `src/services/notificationScheduler.ts`<br>`src/services/notificationBridge.ts`<br>`src/store/NotificationCenterContext.tsx`<br>`src/store/FocusSessionContext.tsx`<br>`src/components/NotificationSettingsPanel.tsx`<br>`src/components/NotificationCenterPopover.tsx`<br>`src/components/InAppReminderBanner.tsx`<br>`src/components/AppearanceSettingsModal.tsx`<br>`src/components/CalendarSyncModal.tsx`<br>`src/components/CommandPalette.tsx`<br>`src/components/TopNavBar.tsx`<br>`src/components/EventDetailDrawer.tsx`<br>`electron/main.ts`<br>`electron/preload.ts`<br>`public/sw.js` | `src/__tests__/notificationSystem.test.tsx`<br>`src/__tests__/themeAndResponsive.test.tsx` |
| **五大排程視角、統一左側側欄與右側待辦翼板** | `src/components/AppSidebar.tsx`<br>`src/components/TopNavBar.tsx`<br>`src/components/TaskInboxDrawer.tsx`<br>`src/components/TimelineView.tsx`<br>`src/components/WeekGridView.tsx`<br>`src/components/MonthView.tsx`<br>`src/components/AgendaListView.tsx` | `src/__tests__/timelineAndViews.test.tsx` |
| **行程圖塊兩段式左滑移除、重複刪除選單與桌面懸停刪除** | `src/components/SwipeableEventCard.tsx`<br>`src/components/RecurringDeleteModal.tsx`<br>`src/hooks/useEventQuickDelete.ts`<br>`src/components/AgendaListView.tsx`<br>`src/components/TimelineView.tsx`<br>`src/components/MonthView.tsx` | `src/__tests__/swipeDelete.test.tsx` |
| **全側頁抽屜、通知中心與提醒橫幅原生滑動手勢及安全帶邊緣開啟** | `src/utils/useDrawerSwipeGesture.ts`<br>`src/styles/index.css`<br>`src/components/AppSidebar.tsx`<br>`src/components/TaskInboxDrawer.tsx`<br>`src/components/EventDetailDrawer.tsx`<br>`src/components/SmartRescheduleDrawer.tsx`<br>`src/components/NotificationCenterPopover.tsx`<br>`src/components/InAppReminderBanner.tsx`<br>`src/App.tsx` | `src/__tests__/drawerSwipeGesture.test.tsx`<br>`src/__tests__/notificationSystem.test.tsx` |
| **UI Moments 14 項純 GPU 微互動與動效節奏** | `src/utils/uiMomentsMotion.ts`<br>`src/components/UiMomentsPrimitives.tsx`<br>`src/styles/index.css` | `src/__tests__/uiMoments.test.tsx` |
| **專注番茄鐘、線上輕音樂與環境音搜尋、統計與共享成員管理** | `src/services/onlineMusicService.ts`<br>`src/services/focusAudioEngine.ts`<br>`src/store/FocusSessionContext.tsx`<br>`src/components/FocusTimerModal.tsx`<br>`src/components/FocusMiniPill.tsx`<br>`src/components/AnalyticsDashboard.tsx`<br>`src/components/SharedCalendarModal.tsx`<br>`src/components/EventDetailDrawer.tsx` | `src/__tests__/onlineMusicService.test.ts`<br>`src/__tests__/focusAudioEngine.test.ts`<br>`src/__tests__/sharedAndFocus.test.tsx`<br>`src/__tests__/sharedInviteAndCleanup.test.tsx` |
| **三套設計風格、亮深雙模式、轉場動畫、Toast 與 `dvh`** | `src/styles/index.css`<br>`src/components/AppearanceSettingsModal.tsx`<br>`src/components/StudioToast.tsx`<br>`src/components/BrandMark.tsx`<br>`src/components/AppPreloaderOverlay.tsx`<br>`src/services/preloadEngine.ts` | `src/__tests__/themeAndResponsive.test.tsx`<br>`scripts/verify-schedule.mjs` |
| **資安防護（嚴格 CSP、CSPRNG 邀請碼輪替與速率限制、FORCE RLS、Electron 隔離與 DevSecOps）** | `vercel.json`<br>`public/boot.js`<br>`supabase/mei_schedule_security_hardening.sql`<br>`supabase/mei_schedule_shared_and_cleanup_migration.sql`<br>`electron/main.ts`<br>`.github/workflows/security.yml`<br>`.github/dependabot.yml`<br>`.gitleaks.toml`<br>`SECURITY.md` | `src/__tests__/securityHardening.test.tsx`<br>`src/__tests__/sharedInviteAndCleanup.test.tsx`<br>`scripts/verify-schedule.mjs` |
| **Supabase Cloud SSO v3.0、離線儲存與同步** | `src/services/supabaseClient.ts`<br>`src/services/memberAuthService.ts`<br>`src/services/localStore.ts`<br>`src/services/scheduleSyncService.ts`<br>`supabase/mei_schedule_migrations.sql`<br>`supabase/mei_schedule_shared_and_cleanup_migration.sql` | `src/__tests__/authAndCrossPlatform.test.tsx`<br>`src/__tests__/sharedInviteAndCleanup.test.tsx` |
| **Electron 桌面端、Capacitor 行動端與 CI/CD** | `electron/main.ts`<br>`electron/preload.ts`<br>`src/services/notificationBridge.ts`<br>`src/services/notificationScheduler.ts`<br>`capacitor.config.ts`<br>`electron-builder.yml`<br>`.github/workflows/ci-and-release.yml` | `src/__tests__/notificationSystem.test.tsx`<br>`scripts/verify-schedule.mjs`<br>`npm run build:electron:check` |

---

## 三、標準必跑驗證指令

每次修改後須確認以下 4 道檢查全數通過：
1. `npx tsc --noEmit` — TypeScript 嚴格型別檢查
2. `npm test` — Vitest 全套單元、元件與整合測試
3. `npm run build` — Vite 正式環境 Web/PWA 打包檢查
4. `npm run build:electron:check` — Electron 主程式編譯與 `scripts/verify-schedule.mjs` 靜態規範快篩
