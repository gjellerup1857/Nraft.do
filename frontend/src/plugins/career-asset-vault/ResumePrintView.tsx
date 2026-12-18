import { h, Fragment } from 'preact';
import { useCallback, useEffect, useMemo, useRef } from 'preact/hooks';
import { DownloadIcon, FileTextIcon } from '../../components/Common/LineIcons';
import { playUISound } from '../../utils/soundHaptics';
import {
  CareerAsset,
  CompiledResumeItem,
  LayoutVariant,
  ResumeProfileInfo,
  ResumeTemplate,
} from './types';

export interface ResumePrintViewProps {
  template: ResumeTemplate | null;
  layoutVariant: LayoutVariant;
  profile?: ResumeProfileInfo;
  assets?: CareerAsset[];
  showPrintButton?: boolean;
  onAfterPrint?: () => void;
}

const PRINT_FALLBACK_TIMEOUT_MS = 5000;

/**
 * 隔離觸發瀏覽器原生文字層 ATS PDF 列印：
 * 僅在列印期間為 body 加上 data-nraft-print-mode="career-resume"，
 * 於 afterprint 或 5 秒保底定時器觸發後立即清除，絕不污染主站一般文件列印。
 */
export function triggerResumePrint(onDone?: () => void): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    onDone?.();
    return () => {};
  }

  let cleaned = false;
  let timerId: number | null = null;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
    window.removeEventListener('afterprint', cleanup);
    if (document.body && document.body.dataset.nraftPrintMode === 'career-resume') {
      delete document.body.dataset.nraftPrintMode;
    }
    onDone?.();
  };

  if (document.body) {
    document.body.dataset.nraftPrintMode = 'career-resume';
  }
  window.addEventListener('afterprint', cleanup, { once: true });
  timerId = window.setTimeout(cleanup, PRINT_FALLBACK_TIMEOUT_MS);

  try {
    if (typeof window.print === 'function') {
      window.print();
    } else {
      cleanup();
    }
  } catch {
    cleanup();
  }

  return cleanup;
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const clean = raw.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
  }
  return result;
}

function getSectionLabels(variant: LayoutVariant) {
  if (variant === 'en_cv') {
    return {
      summary: 'SUMMARY',
      experience: 'EXPERIENCE',
      project: 'PROJECTS',
      skill: 'SKILLS',
      cert: 'CERTIFICATIONS',
      metrics: 'KEY IMPACT',
    };
  }
  return {
    summary: '個人摘要',
    experience: '工作經歷',
    project: '關鍵專案成就',
    skill: '核心技能',
    cert: '專業認證',
    metrics: '量化成果亮點',
  };
}

export function ResumePrintView({
  template,
  layoutVariant,
  profile,
  assets,
  showPrintButton = true,
  onAfterPrint,
}: ResumePrintViewProps) {
  const activeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      if (activeCleanupRef.current) {
        const cleanup = activeCleanupRef.current;
        activeCleanupRef.current = null;
        cleanup();
      }
    };
  }, []);

  const handlePrint = useCallback(() => {
    playUISound('click');
    if (activeCleanupRef.current) {
      const prevCleanup = activeCleanupRef.current;
      activeCleanupRef.current = null;
      prevCleanup();
    }
    activeCleanupRef.current = triggerResumePrint(() => {
      activeCleanupRef.current = null;
      onAfterPrint?.();
    });
  }, [onAfterPrint]);

  const grouped = useMemo(() => {
    const items = template?.selectedItems || [];
    const assetById = new Map<string, CareerAsset>();
    for (const asset of assets || []) {
      if (asset?.id) assetById.set(asset.id, asset);
    }

    // 二次防禦：確保任何 private_only 資產不會進入列印 DOM
    const visibleItems = items.filter((item) => {
      const linked = item.sourceAssetId ? assetById.get(item.sourceAssetId) : undefined;
      return !linked || linked.privacyTier !== 'private_only';
    });

    const summary: CompiledResumeItem[] = [];
    const experience: CompiledResumeItem[] = [];
    const project: CompiledResumeItem[] = [];
    const skill: CompiledResumeItem[] = [];
    const cert: CompiledResumeItem[] = [];
    const allSkills: string[] = [];
    const allMetrics: string[] = [];

    for (const item of visibleItems) {
      if (item.section === 'summary') summary.push(item);
      else if (item.section === 'experience') experience.push(item);
      else if (item.section === 'project') project.push(item);
      else if (item.section === 'skill') skill.push(item);
      else if (item.section === 'cert') cert.push(item);

      if (Array.isArray(item.skills)) allSkills.push(...item.skills);
      if (item.section === 'skill') {
        if (item.heading) allSkills.push(item.heading);
        if (Array.isArray(item.bullets)) allSkills.push(...item.bullets);
      }
      if (Array.isArray(item.metrics)) allMetrics.push(...item.metrics);
    }

    return {
      totalCount: visibleItems.length,
      summary,
      experience,
      project,
      skill,
      cert,
      skillTags: uniqueStrings(allSkills),
      metricHighlights: uniqueStrings(allMetrics),
    };
  }, [template, assets]);

  const labels = useMemo(() => getSectionLabels(layoutVariant), [layoutVariant]);

  if (!template) {
    return (
      <div class="cv-print-empty" data-testid="cv-print-empty">
        <FileTextIcon size={24} />
        <p>請先選擇或建立一份履歷模板，即可即時預覽並匯出原生文字層 ATS PDF。</p>
      </div>
    );
  }

  const displayName =
    profile?.name?.trim() ||
    (layoutVariant === 'en_cv' ? 'Candidate Name' : '應徵者姓名');
  const displayHeadline =
    profile?.headline?.trim() ||
    template.jdRequirements?.title?.trim() ||
    template.name;
  const contactLine = [
    profile?.email?.trim(),
    profile?.phone?.trim(),
    profile?.location?.trim(),
    profile?.website?.trim(),
  ].filter(Boolean);

  const renderItemCard = (item: CompiledResumeItem) => (
    <div class="nraft-resume-entry" key={item.id} data-asset-id={item.sourceAssetId}>
      <div class="nraft-resume-entry__head">
        <div class="nraft-resume-entry__titles">
          <h3 class="nraft-resume-entry__heading">{item.heading}</h3>
          {item.subheading && (
            <span class="nraft-resume-entry__subheading">{item.subheading}</span>
          )}
        </div>
        {item.period && <span class="nraft-resume-entry__period">{item.period}</span>}
      </div>
      {item.bullets && item.bullets.length > 0 && (
        <ul class="nraft-resume-entry__bullets">
          {item.bullets
            .filter((b) => Boolean(b && b.trim()))
            .map((bullet, idx) => (
              <li key={`${item.id}-b-${idx}`}>{bullet}</li>
            ))}
        </ul>
      )}
      {item.metrics && item.metrics.length > 0 && (
        <p class="nraft-resume-entry__metrics">
          <strong>{layoutVariant === 'en_cv' ? 'Metrics: ' : '量化指標：'}</strong>
          {item.metrics.join(' · ')}
        </p>
      )}
      {item.skills && item.skills.length > 0 && layoutVariant !== 'cake_dense' && (
        <p class="nraft-resume-entry__skills">
          <strong>{layoutVariant === 'en_cv' ? 'Tech / Skills: ' : '核心技能：'}</strong>
          {item.skills.join(', ')}
        </p>
      )}
    </div>
  );

  const renderSummarySection = () => {
    if (grouped.summary.length === 0) return null;
    return (
      <section class="nraft-resume-section">
        <h2 class="nraft-resume-section__title">{labels.summary}</h2>
        <div class="nraft-resume-summary">
          {grouped.summary.map((item) => (
            <Fragment key={item.id}>
              {item.bullets.length > 0 ? (
                item.bullets.map((line, i) => <p key={`${item.id}-s-${i}`}>{line}</p>)
              ) : (
                <p>{item.heading}</p>
              )}
            </Fragment>
          ))}
        </div>
      </section>
    );
  };

  const renderSkillsSection = () => {
    if (grouped.skill.length === 0 && grouped.skillTags.length === 0) return null;
    return (
      <section class="nraft-resume-section">
        <h2 class="nraft-resume-section__title">{labels.skill}</h2>
        {grouped.skill.length > 0 ? (
          <div class="nraft-resume-skill-groups">
            {grouped.skill.map((item) => (
              <div class="nraft-resume-skill-group" key={item.id}>
                <span class="nraft-resume-skill-group__name">{item.heading}</span>
                <span class="nraft-resume-skill-group__list">
                  {uniqueStrings([...(item.skills || []), ...(item.bullets || [])]).join(' · ')}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p class="nraft-resume-skill-inline">{grouped.skillTags.join(' · ')}</p>
        )}
      </section>
    );
  };

  const renderCertSection = () => {
    if (grouped.cert.length === 0) return null;
    return (
      <section class="nraft-resume-section">
        <h2 class="nraft-resume-section__title">{labels.cert}</h2>
        <ul class="nraft-resume-cert-list">
          {grouped.cert.map((item) => (
            <li key={item.id}>
              <strong>{item.heading}</strong>
              {item.subheading ? ` — ${item.subheading}` : ''}
              {item.period ? ` (${item.period})` : ''}
            </li>
          ))}
        </ul>
      </section>
    );
  };

  return (
    <div class="cv-print-wrapper">
      {showPrintButton && (
        <div class="cv-print-toolbar no-print">
          <div class="cv-print-toolbar__meta">
            <span class="cv-print-toolbar__badge">純文字層 ATS 相容</span>
            <span class="cv-print-toolbar__count">共 {grouped.totalCount} 項已綁定資產條目</span>
          </div>
          <button
            type="button"
            class="cv-btn cv-btn--primary"
            data-testid="cv-print-ats-btn"
            onClick={handlePrint}
          >
            <DownloadIcon size={15} />
            <span>匯出原生文字層 ATS PDF</span>
          </button>
        </div>
      )}

      <article
        class={`nraft-resume-print-root nraft-resume-print-root--${layoutVariant}`}
        data-testid="nraft-resume-print-root"
        data-layout-variant={layoutVariant}
      >
        <header class="nraft-resume-header">
          <div class="nraft-resume-header__identity">
            <h1 class="nraft-resume-header__name">{displayName}</h1>
            {displayHeadline && <p class="nraft-resume-header__headline">{displayHeadline}</p>}
          </div>
          {contactLine.length > 0 && (
            <p class="nraft-resume-header__contact">{contactLine.join('  |  ')}</p>
          )}
        </header>

        {layoutVariant === 'cake_dense' ? (
          <div class="nraft-resume-cake-grid">
            <div class="nraft-resume-cake-main">
              {grouped.experience.length > 0 && (
                <section class="nraft-resume-section">
                  <h2 class="nraft-resume-section__title">{labels.experience}</h2>
                  {grouped.experience.map(renderItemCard)}
                </section>
              )}
              {grouped.project.length > 0 && (
                <section class="nraft-resume-section">
                  <h2 class="nraft-resume-section__title">{labels.project}</h2>
                  {grouped.project.map(renderItemCard)}
                </section>
              )}
            </div>
            <aside class="nraft-resume-cake-side">
              {renderSummarySection()}
              {grouped.metricHighlights.length > 0 && (
                <section class="nraft-resume-section">
                  <h2 class="nraft-resume-section__title">{labels.metrics}</h2>
                  <ul class="nraft-resume-metric-list">
                    {grouped.metricHighlights.slice(0, 6).map((m, idx) => (
                      <li key={`metric-${idx}`}>{m}</li>
                    ))}
                  </ul>
                </section>
              )}
              {renderSkillsSection()}
              {renderCertSection()}
            </aside>
          </div>
        ) : (
          <div class="nraft-resume-linear">
            {renderSummarySection()}
            {grouped.experience.length > 0 && (
              <section class="nraft-resume-section">
                <h2 class="nraft-resume-section__title">{labels.experience}</h2>
                {grouped.experience.map(renderItemCard)}
              </section>
            )}
            {grouped.project.length > 0 && (
              <section class="nraft-resume-section">
                <h2 class="nraft-resume-section__title">{labels.project}</h2>
                {grouped.project.map(renderItemCard)}
              </section>
            )}
            {renderSkillsSection()}
            {renderCertSection()}
          </div>
        )}
      </article>
    </div>
  );
}

export default ResumePrintView;
