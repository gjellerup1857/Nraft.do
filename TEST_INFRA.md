# E2E Test Infra: Nraft.do (Nraft Parity)

## Test Philosophy
- **Opaque-box & Requirement-driven**: Derived directly from `ORIGINAL_REQUEST.md` and live Nraft specifications, exercising the application as an end-user without relying on internal implementation details.
- **Methodology**: Systematic 4-tier test design:
  - **Tier 1 - Feature Coverage**: Minimum 5 tests per user-visible feature verifying equivalence-class happy paths.
  - **Tier 2 - Boundary & Corner Cases**: Minimum 5 boundary/corner/negative tests per feature (empty input, maximum bounds, IME composition interruptions, rapid splits, deep nesting).
  - **Tier 3 - Cross-Feature Combinations**: Pairwise combination tests covering interactions between editor, cards, sidebar, trash, and search.
  - **Tier 4 - Real-World Application Scenarios**: Multi-feature end-user workflows representing real-world productivity workloads.
  - **Tier 5 - Adversarial Coverage Hardening**: White-box adversarial testing initiated in Milestone 6.

## Feature Inventory & Test Coverage Matrix
| # | Feature | Requirement Source | Tier 1 | Tier 2 | Tier 3 |
|---|---------|-------------------|:------:|:------:|:------:|
| 1 | Workspace Sidebar & Navigation | ORIGINAL_REQUEST §Workspace & Nav | 5 | 5 | ✓ |
| 2 | Document Tree & Hierarchy CRUD | ORIGINAL_REQUEST §Workspace & Nav | 5 | 5 | ✓ |
| 3 | Core Block Types (text, headings, lists, todo, quote, code, divider) | ORIGINAL_REQUEST §Editor & Block | 5 | 5 | ✓ |
| 4 | Slash Commands & Keyboard Shortcuts | ORIGINAL_REQUEST §Editor & Block | 5 | 5 | ✓ |
| 5 | Bubble Toolbar & Inline Formatting | ORIGINAL_REQUEST §Editor & Block | 5 | 5 | ✓ |
| 6 | IME Composition Shielding & Rapid Input | ORIGINAL_REQUEST §Editor & Block | 5 | 5 | ✓ |
| 7 | Page-in-Page & Card Rendering | ORIGINAL_REQUEST §Cards & Sub-Pages | 5 | 5 | ✓ |
| 8 | Drill-down Navigation & Breadcrumbs | ORIGINAL_REQUEST §Cards & Sub-Pages | 5 | 5 | ✓ |
| 9 | Backend Atomic Persistence & Concurrency | ORIGINAL_REQUEST §Arch Continuity | 5 | 5 | ✓ |
| 10 | Trash & Restore Lifecycle | ORIGINAL_REQUEST Follow-up | 5 | 5 | ✓ |
| 11 | Full-Text Search & Quick Open | ORIGINAL_REQUEST Follow-up | 5 | 5 | ✓ |
| 12 | Inspector Drawer & Page Styling | ORIGINAL_REQUEST Follow-up | 5 | 5 | ✓ |

## Test Architecture
- **Test Runner**: Vitest / Puppeteer Core for browser-level E2E tests (`npm --prefix frontend run test` & `npm --prefix frontend run test:e2e`); Go test suite for backend atomic persistence (`cd backend && go test -v ./...`).
- **Pass/Fail Semantics**: All test suites must pass with exit code 0 and zero console errors.
- **Directory Layout**:
  - `frontend/src/__tests__/`: Unit, integration, and feature tests.
  - `frontend/src/__tests__/e2e/`: Browser automation end-to-end user journeys.
  - `backend/internal/handler/`: Handler test suites and concurrency validation.

## Real-World Application Scenarios (Tier 4)
| # | Scenario | Features Exercised | Complexity |
|---|----------|--------------------|------------|
| 1 | Full Project Brief Creation | H1, Paragraphs, Todo list, Card subpages, Tagging, Inspector full-width | High |
| 2 | Meeting Notes & Action Items Hub | Daily Notes, Calendar integration, Tasks extraction, Checklist state sync | High |
| 3 | Deeply Nested Knowledge Base | Folder hierarchy, Page-in-page nesting (3 levels deep), Breadcrumb navigation | High |
| 4 | Document Reorganization & Trash Recovery | Drag-and-drop tree reordering, Move to folder, Soft-delete to Trash, Document Restore | Medium |
| 5 | Live Search & Quick Jump Palette | Creating multiple tagged docs, Full-text keyword search, Snippet navigation | Medium |
| 6 | Offline Sync & Atomic Concurrent Writes | Rapid simultaneous edits, Atomic POSIX verification, Offline conflict copy recovery | High |

## Coverage Thresholds
- **Tier 1 (Feature Coverage)**: ≥60 tests (12 features × 5 tests).
- **Tier 2 (Boundary & Corner)**: ≥60 tests (12 features × 5 tests).
- **Tier 3 (Cross-Feature Pairwise)**: ≥12 pairwise scenario tests.
- **Tier 4 (Real-World Workloads)**: ≥6 end-to-end application scenarios.
- **Total Minimum Target**: ≥138 tests across Tiers 1-4.
