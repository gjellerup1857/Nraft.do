# Project: Nraft.do (Nraft Parity Evolution)

## Architecture
- **Frontend Architecture**: Preact 10, `@preact/signals` for reactive state management, TypeScript, SCSS with Morandi / Nraft Design Tokens. Zero bloated rich-text abstractions (no Slate/ProseMirror/Quill); native `contentEditable` + DOM Selection + Signal-driven data pipeline.
- **Backend Architecture**: Go 1.26 with Go Chi v5 HTTP router, POSIX atomic storage engine (`os.Rename` with path-specific RWMutexes), multi-tenant workspace isolation (`data/workspaces/{wsID}/`), and Cloudflare R2 backup synchronization.
- **Data Flow**:
  - Unidirectional reactive store: User edits trigger local contentEditable events with IME composition shielding (60ms debounce) -> state changes update Preact Signals (`currentDoc`) -> autosave triggers atomic POSIX writes to Go backend via `/api/v1/workspaces/{ws}/docs/{id}`.
  - Drill-down sub-page system: Page/Card blocks reference `subDocId` -> rendered seamlessly inline or drilled down with persistent breadcrumb trail (`docBreadcrumbs`).

## Feature Inventory
Every mined feature, gap, and live Nraft specification assigned to an authoritative milestone.
| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| 1 | Backend Reordering & Order Attribute | Support manual position ranking (`Order float64`) on Folders and DocSummaries + batch reorder API | M1 | explorer_backend |
| 2 | Backend Folder Modification API | Implement `PUT /api/v1/workspaces/{ws}/folders/{id}` to support rename, icon, and parent updates | M1 | explorer_backend |
| 3 | Backend Document Cover, Icon & Style Schema | Elevate `CoverImage`, `Icon`, and `PageStyle` (width, font) to top-level Document & DocSummary | M1 | explorer_backend |
| 4 | Backend Trash & Soft Delete Lifecycle | Implement `DeletedAt int64`, `GET /trash`, and `POST /docs/{id}/restore` | M1 | explorer_backend |
| 5 | Backend Full-Text Search API | Implement REST endpoint `GET /api/v1/workspaces/{ws}/search?q=...` | M1 | explorer_backend |
| 6 | Backend Tag Aggregation API | Implement `GET /api/v1/workspaces/{ws}/tags` returning tag frequencies and document associations | M1 | explorer_backend |
| 7 | Backend Multi-format Export API | Implement `GET /api/v1/workspaces/{ws}/docs/{id}/export?format=markdown\|zip` | M1 | explorer_backend |
| 8 | Nraft Color & Accent Tokens | Dark base `#18181b`, Nav `rgba(24,24,27,0.85)` blur(16px), 6 accents (blue, pink, green, purple, yellow, gray) | M2 | spec_miner & follow-up |
| 9 | Nraft Typography & Diffuse Shadows | Sans/Serif/Mono/Round families, 32-36px Title to 15-16px Body (lh 1.65), signature diffuse shadows | M2 | spec_miner & follow-up |
| 10 | Card Golden Ratio & 0.43 Paper Preview | Grid cards 297x371 (ratio 1.25, 78% preview / 22% info), 0.43 scale miniature paper preview | M2 | spec_miner & follow-up |
| 11 | Block Drag-and-Drop Reordering | Handle (⋮⋮) native drag-and-drop reordering with visual blue insertion indicator line | M3 | explorer_frontend |
| 12 | Toggle List Block | Expandable/collapsible list container block with toggle arrow and nested block support | M3 | explorer_frontend & spec_miner |
| 13 | Callout Block with Overhang | Highlighted container block supporting icon, Morandi background, and negative margin overhang | M3 | explorer_frontend & spec_miner |
| 14 | Bubble Toolbar Extensions | Floating pill toolbar (318x36px, radius 8px) supporting TeX formulas, @mentions, comments, and color highlights | M3 | follow-up & spec_miner |
| 15 | Editor Left Panel (4 Tabs) | 280px left panel with Outline, In-doc Tasks, Attachments, and Find & Replace (with regex/counter) | M3 | follow-up |
| 16 | Sidebar Layout & Navigation Parity | 260-280px sidebar, 32px nav items (Documents, Tasks, Calendar, Shared, Templates, Trash), folder badges | M4 | follow-up |
| 17 | Workspace Settings Modal | 840x560px 2-column modal supporting System/Light/Dark theme and 6-accent color picker | M4 | follow-up |
| 18 | Top Header & Search Capsule | 48px header, 240-320px pill search capsule expanding to 512px modal, 3-dot menu with options | M4 | follow-up |
| 19 | Sidebar Tree Drag-and-Drop | Direct drag-and-drop nesting and reordering of documents and folders in the left sidebar tree | M4 | explorer_frontend |
| 20 | Inspector Drawer (4 Tabs) | 36x160px pill expanding to 288px drawer: Insert (+), Format (Aa), Style (Paintbrush), Info & Actions (ⓘ) | M5 | follow-up |
| 21 | TasksHub Kanban View | Multi-column Kanban board view (Todo, In Progress, Done) with drag-and-drop status transitions | M5 | explorer_frontend |
| 22 | Calendar Hub Dual-Column Timeline | Left month picker, right chronological daily notes cards with task integration | M5 | follow-up |
| 23 | E2E Regression & Feature Verification | Complete Tiers 1-4 opaque-box acceptance test suite covering 100% of Nraft features | M6 | ORIGINAL_REQUEST |
| 24 | Adversarial Hardening & Stress Testing | Tier 5 white-box challenger tests (IME, rapid typing, large subdoc nesting, concurrency) | M6 | ORIGINAL_REQUEST |

## Milestones
| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| 1 | M1: Backend Parity & Storage Extensions | Features 1-7: Order attributes, Folder PUT, Cover/Icon/Style metadata, Trash lifecycle, Search API, Tag aggregation, Export API | none | DONE |
| 2 | M2: Nraft Design Tokens & Visual Parity | Features 8-10: Dark/Light palettes, 6 accents, typography hierarchy, diffuse shadows, 0.43 card paper preview, golden ratio grid | none | DONE |
| 3 | M3: Block Editor Suite Enhancements | Features 11-15: Block D&D reordering handle, Toggle List, Callout block, Bubble toolbar extensions, Editor 4-tab left drawer | M2 | DONE |
| 4 | M4: Workspace Navigation & Sidebar Parity | Features 16-19: Sidebar 260-280px, 840x560 workspace settings modal, 48px header with 512px search modal, sidebar tree D&D | M1, M2 | DONE |
| 5 | M5: Inspector Drawer & Tasks/Calendar Parity | Features 20-22: 288px 4-tab Inspector drawer, TasksHub Kanban board, Calendar dual-column timeline | M2, M3 | DONE |
| 6 | M6: Full E2E Test Suite Pass & Adversarial Hardening | Features 23-24: 100% E2E test pass across Tiers 1-4 + Tier 5 adversarial stress hardening | M1, M2, M3, M4, M5 | DONE |

## Interface Contracts

### Backend ↔ Frontend API Contract
1. **Document Tree & Reordering**:
   - `POST /api/v1/workspaces/{ws}/docs/reorder`: `{ "parentFolderId": string, "orderedDocIds": string[] }` -> returns `{ "ok": true }`.
   - `PUT /api/v1/workspaces/{ws}/folders/{id}`: `{ "name": string, "parentId": string, "icon": string, "order": number }` -> returns updated `Folder`.
2. **Metadata & Styling**:
   - `Document`: Added fields: `coverImage string`, `icon string`, `pageStyle { fullWidth bool, fontFamily string, theme string }`.
   - `DocSummary`: Added fields: `coverImage string`, `icon string`, `order float64`, `deletedAt int64`.
3. **Trash Lifecycle**:
   - `GET /api/v1/workspaces/{ws}/trash`: Returns `{ "docs": DocSummary[], "folders": Folder[] }` where `deletedAt > 0`.
   - `POST /api/v1/workspaces/{ws}/docs/{id}/restore`: Restores soft-deleted document.
   - `DELETE /api/v1/workspaces/{ws}/trash/{id}`: Permanently purges document.
4. **Search & Tags**:
   - `GET /api/v1/workspaces/{ws}/search?q={query}`: Returns `{ "results": [{ "docId": string, "title": string, "snippet": string, "matchType": "title"|"content"|"tag" }] }`.
   - `GET /api/v1/workspaces/{ws}/tags`: Returns `{ "tags": [{ "name": string, "count": number, "docIds": string[] }] }`.
5. **Export**:
   - `GET /api/v1/workspaces/{ws}/docs/{id}/export?format=markdown|zip`: Streams file attachment.

### Frontend Component Contracts
1. **Block Item Interface**:
   ```typescript
   export interface Block {
     id: string;
     type: 'paragraph' | 'heading' | 'todo' | 'list' | 'quote' | 'code' | 'divider' | 'card' | 'page' | 'toggle' | 'callout';
     content: string;
     meta?: {
       level?: number;
       checked?: boolean;
       orderIndex?: number;
       indent?: number;
       subDocId?: string;
       cardStyle?: 'top-cover' | 'center-icon' | 'split' | 'full-bg' | 'minimal' | 'plain' | 'paper';
       cardTheme?: string;
       collapsed?: boolean;
       icon?: string;
     };
   }
   ```
2. **Design Token CSS Variables (`_variables.scss`)**:
   - `--bg-canvas`: `#fdfbf7` (light), `#18181b` (dark).
   - `--nav-bg`: `rgba(255, 255, 255, 0.85)` (light), `rgba(24, 24, 27, 0.85)` (dark) with `backdrop-filter: blur(16px)`.
   - `--accent-color`: `#2080f0` (blue), `#e11d48` (pink), `#10b981` (green), `#8b5cf6` (purple), `#f59e0b` (yellow), `#71717a` (gray).
   - `--card-paper-scale`: `0.43`.

## Code Layout
- `backend/`:
  - `cmd/server/main.go`: Route registration & server entry point.
  - `internal/model/types.go`: Canonical Go data models.
  - `internal/storage/atomic.go`: POSIX atomic storage engine.
  - `internal/handler/`: HTTP handlers (`doc.go`, `folder.go`, `workspace.go`, `search.go`, `trash.go`, `export.go`).
- `frontend/`:
  - `src/components/Editor/`: Block editor suite (`BlockEditor.tsx`, `BlockItem.tsx`, `CardBlockItem.tsx`, `PageBlockItem.tsx`, `SlashMenu.tsx`, `BubbleToolbar.tsx`, `BlockContextMenu.tsx`, `CardStyleModal.tsx`).
  - `src/components/Layout/`: Sidebar, top header, tabs, and workspace switcher.
  - `src/components/Inspector/`: Right-side inspector drawer (Insert, Format, Style, Info).
  - `src/components/Tasks/`: Tasks hub and Kanban view.
  - `src/components/Calendar/`: Daily notes and calendar hub.
  - `src/state/`: Preact signals store (`docs.ts`, `ui.ts`).
  - `src/styles/`: SCSS design tokens, mixins, and responsive breakpoints.
