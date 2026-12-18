import {
  CareerAsset,
  CompiledResumeItem,
  JsonResumeExport,
  PlatformExportSection,
  ResumeProfileInfo,
  ResumeTemplate,
  VerifiableAssetClaim,
} from './types';

/**
 * 精準統計 104 / 1111 平台欄位字數：
 * 統一換行符並以 Unicode 碼點計算（避免擴充漢字或 Emoji 代理對重複計字）。
 */
export function countPlatformChars(text: string): number {
  if (!text) return 0;
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return 0;
  return Array.from(normalized).length;
}

function cleanStrings(list?: string[]): string[] {
  if (!Array.isArray(list)) return [];
  return list.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean);
}

function uniqueStrings(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function formatItemBlock(item: CompiledResumeItem): string {
  const headerParts: string[] = [];
  const mainHeading = item.heading?.trim() || '未命名條目';
  if (item.subheading?.trim()) {
    headerParts.push(`【${mainHeading}｜${item.subheading.trim()}】`);
  } else {
    headerParts.push(`【${mainHeading}】`);
  }
  if (item.period?.trim()) {
    headerParts.push(`（${item.period.trim()}）`);
  }

  const lines: string[] = [headerParts.join('')];
  const bullets = cleanStrings(item.bullets);
  for (const b of bullets) {
    lines.push(`• ${b}`);
  }
  const metrics = cleanStrings(item.metrics);
  if (metrics.length > 0) {
    lines.push(`量化成果：${metrics.join('、')}`);
  }
  const skills = cleanStrings(item.skills);
  if (skills.length > 0) {
    lines.push(`運用技能：${skills.join(' / ')}`);
  }
  return lines.join('\n');
}

function collectAllSkills(items: CompiledResumeItem[]): string[] {
  const collected: string[] = [];
  for (const item of items) {
    if (item.section === 'skill') {
      if (item.heading?.trim()) collected.push(item.heading.trim());
      collected.push(...cleanStrings(item.bullets));
    }
    collected.push(...cleanStrings(item.skills));
  }
  return uniqueStrings(collected);
}

/**
 * 依據當前履歷模板組裝 104 / 1111 分段複製欄位與即時字數統計。
 */
export function build104Sections(
  template: ResumeTemplate,
  profileName?: string
): PlatformExportSection[] {
  const items = Array.isArray(template.selectedItems) ? template.selectedItems : [];
  const summaryItems = items.filter((item) => item.section === 'summary');
  const experienceItems = items.filter((item) => item.section === 'experience');
  const projectItems = items.filter((item) => item.section === 'project');
  const certItems = items.filter((item) => item.section === 'cert');
  const allSkills = collectAllSkills(items);

  // 1. 個人特色 / 摘要
  let summaryContent = '';
  if (summaryItems.length > 0) {
    summaryContent = summaryItems
      .map((item) => {
        const bullets = cleanStrings(item.bullets);
        if (bullets.length > 0) return bullets.join('\n');
        return [item.heading, item.subheading].filter(Boolean).join(' — ');
      })
      .filter(Boolean)
      .join('\n\n');
  } else {
    const autoParts: string[] = [];
    const targetTitle = template.jdRequirements?.title?.trim() || template.name?.trim();
    if (targetTitle) {
      autoParts.push(`聚焦「${targetTitle}」目標定位，累積 ${experienceItems.length} 段代表性工作經歷與 ${projectItems.length} 項關鍵專案成果。`);
    }
    if (allSkills.length > 0) {
      autoParts.push(`核心專長涵蓋：${allSkills.slice(0, 10).join('、')}。`);
    }
    const topMetrics = uniqueStrings(
      items.flatMap((item) => cleanStrings(item.metrics))
    ).slice(0, 4);
    if (topMetrics.length > 0) {
      autoParts.push(`代表量化成果：${topMetrics.join('；')}。`);
    }
    summaryContent = autoParts.join('\n');
  }

  // 2. 職務說明與經歷
  const experienceContent = experienceItems.map(formatItemBlock).join('\n\n');

  // 3. 專案成就（含認證與代表成果）
  const projectBlocks = projectItems.map(formatItemBlock);
  if (certItems.length > 0) {
    const certLines = certItems.map((item) => {
      const parts = [item.heading, item.subheading, item.period].filter(Boolean);
      const bullets = cleanStrings(item.bullets);
      return bullets.length > 0 ? `• ${parts.join('｜')}：${bullets.join('；')}` : `• ${parts.join('｜')}`;
    });
    projectBlocks.push(`【專業認證與資格】\n${certLines.join('\n')}`);
  }
  const projectContent = projectBlocks.join('\n\n');

  // 4. 自傳草稿（完全基於已核准資產條目編織，不編造未記錄數字）
  const bioParagraphs: string[] = [];
  const greetingName = profileName?.trim() ? `您好，我是${profileName.trim()}。` : '您好：';
  if (summaryContent) {
    bioParagraphs.push(`${greetingName}\n${summaryContent}`);
  } else {
    bioParagraphs.push(greetingName);
  }

  if (experienceItems.length > 0) {
    const expHighlights = experienceItems
      .slice(0, 3)
      .map((item) => {
        const titleLabel = [item.subheading, item.heading].filter(Boolean).join('擔任');
        const firstBullet = cleanStrings(item.bullets)[0];
        const metricStr = cleanStrings(item.metrics).slice(0, 2).join('、');
        const detail = [firstBullet, metricStr ? `達成${metricStr}` : ''].filter(Boolean).join('，');
        return detail ? `於${titleLabel}期間，${detail}。` : `曾於${titleLabel}累積實務經驗。`;
      })
      .join('\n');
    bioParagraphs.push(`【職涯歷程】\n${expHighlights}`);
  }

  if (projectItems.length > 0) {
    const projHighlights = projectItems
      .slice(0, 3)
      .map((item) => {
        const bullets = cleanStrings(item.bullets).slice(0, 2).join('；');
        const metrics = cleanStrings(item.metrics).slice(0, 2).join('、');
        const suffix = metrics ? `（量化成果：${metrics}）` : '';
        return `• ${item.heading}${bullets ? `：${bullets}` : ''}${suffix}`;
      })
      .join('\n');
    bioParagraphs.push(`【關鍵專案與解決問題能力】\n${projHighlights}`);
  }

  if (allSkills.length > 0) {
    const targetHint = template.jdRequirements?.title?.trim()
      ? `期待能將上述經驗與技能投入貴團隊「${template.jdRequirements.title.trim()}」職務，持續創造可衡量的產品與技術價值。`
      : '期待能將上述實戰經驗與跨域協作能力帶入團隊，持續交付具體可衡量的業務成果。';
    bioParagraphs.push(`【核心技能與展望】\n熟悉 ${allSkills.slice(0, 12).join('、')}。\n${targetHint}`);
  }

  const autobiographyContent = bioParagraphs.filter(Boolean).join('\n\n');

  const rawSections: Array<Omit<PlatformExportSection, 'charCount'>> = [
    {
      id: 'summary',
      label: '個人特色 / 摘要',
      limitHint: '建議 500 字內（104 個人特色上限 500 字）',
      charLimit: 500,
      content: summaryContent,
    },
    {
      id: 'experience',
      label: '職務說明與經歷',
      limitHint: '建議 2,000 字內（104 工作說明欄上限）',
      charLimit: 2000,
      content: experienceContent,
    },
    {
      id: 'projects',
      label: '專案成就',
      limitHint: '建議 1,500 字內（專案成就／作品集說明）',
      charLimit: 1500,
      content: projectContent,
    },
    {
      id: 'autobiography',
      label: '自傳草稿',
      limitHint: '建議 800–2,000 字（104 中文自傳上限 4,000 字）',
      charLimit: 4000,
      content: autobiographyContent,
    },
  ];

  return rawSections.map((section) => ({
    ...section,
    charCount: countPlatformChars(section.content),
  }));
}

function splitPeriod(period?: string): { startDate?: string; endDate?: string } {
  if (!period || !period.trim()) return {};
  const parts = period
    .split(/\s*(?:–|—|~|至|to|-)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length >= 2) {
    return {
      startDate: parts[0],
      endDate: /present|至今|現在/i.test(parts[1]) ? undefined : parts[1],
    };
  }
  return { startDate: parts[0] };
}

/**
 * 產出符合 JSON Resume Schema 並內嵌 W3C VC 2.0 / LER 預留欄位
 * (`x-nraft-verifiable-claims`) 的可驗證履歷結構。
 * 防禦性過濾任何誤傳的 `private_only` 資產。
 */
export function buildJsonResumeWithVC(
  template: ResumeTemplate,
  assets: CareerAsset[],
  profile?: ResumeProfileInfo
): JsonResumeExport {
  const assetById = new Map<string, CareerAsset>();
  for (const asset of assets || []) {
    if (asset && asset.id) {
      assetById.set(asset.id, asset);
    }
  }

  // 安全防線：二次排除任何被標記為 private_only 的資產條目
  const safeItems = (template.selectedItems || []).filter((item) => {
    const linked = item.sourceAssetId ? assetById.get(item.sourceAssetId) : undefined;
    return !linked || linked.privacyTier !== 'private_only';
  });

  const summaryTexts = safeItems
    .filter((i) => i.section === 'summary')
    .flatMap((i) => {
      const bullets = cleanStrings(i.bullets);
      return bullets.length > 0 ? bullets : [i.heading].filter(Boolean);
    });

  const work = safeItems
    .filter((i) => i.section === 'experience')
    .map((item) => {
      const linked = item.sourceAssetId ? assetById.get(item.sourceAssetId) : undefined;
      const periodSplit = splitPeriod(item.period);
      const startDate = linked?.startIso || periodSplit.startDate;
      const endDate =
        linked?.endIso && !/present|至今/i.test(linked.endIso)
          ? linked.endIso
          : periodSplit.endDate;
      return {
        name: linked?.org || item.subheading || item.heading,
        position: linked?.role || item.heading,
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
        ...(linked?.star?.situation ? { summary: linked.star.situation } : {}),
        highlights: uniqueStrings([
          ...cleanStrings(item.bullets),
          ...cleanStrings(item.metrics),
        ]),
      };
    });

  const projects = safeItems
    .filter((i) => i.section === 'project')
    .map((item) => {
      const linked = item.sourceAssetId ? assetById.get(item.sourceAssetId) : undefined;
      const periodSplit = splitPeriod(item.period);
      const startDate = linked?.startIso || periodSplit.startDate;
      const endDate =
        linked?.endIso && !/present|至今/i.test(linked.endIso)
          ? linked.endIso
          : periodSplit.endDate;
      return {
        name: item.heading || linked?.title || 'Project',
        ...(item.subheading || linked?.org ? { description: item.subheading || linked?.org } : {}),
        ...(startDate ? { startDate } : {}),
        ...(endDate ? { endDate } : {}),
        highlights: uniqueStrings([
          ...cleanStrings(item.bullets),
          ...cleanStrings(item.metrics),
        ]),
        keywords: uniqueStrings([
          ...cleanStrings(item.skills),
          ...(linked ? cleanStrings(linked.skills) : []),
        ]),
      };
    });

  const skillItems = safeItems.filter((i) => i.section === 'skill');
  const skills: Array<{ name: string; keywords: string[] }> = [];
  if (skillItems.length > 0) {
    for (const item of skillItems) {
      const keywords = uniqueStrings([
        ...cleanStrings(item.skills),
        ...cleanStrings(item.bullets),
      ]);
      skills.push({
        name: item.heading || 'Core Skills',
        keywords: keywords.length > 0 ? keywords : [item.heading].filter(Boolean),
      });
    }
  } else {
    const aggregated = collectAllSkills(safeItems);
    if (aggregated.length > 0) {
      skills.push({
        name: 'Core Skills',
        keywords: aggregated,
      });
    }
  }

  const certificates = safeItems
    .filter((i) => i.section === 'cert')
    .map((item) => {
      const linked = item.sourceAssetId ? assetById.get(item.sourceAssetId) : undefined;
      const periodSplit = splitPeriod(item.period);
      return {
        name: item.heading || linked?.title || 'Certification',
        ...(linked?.org || item.subheading ? { issuer: linked?.org || item.subheading } : {}),
        ...(linked?.startIso || periodSplit.startDate
          ? { date: linked?.startIso || periodSplit.startDate }
          : {}),
      };
    });

  // 構建 W3C Verifiable Credentials 2.0 / LER 預留憑證主張列表（依 sourceAssetId 聚合）
  const claimsByAsset = new Map<string, VerifiableAssetClaim>();
  for (const item of safeItems) {
    const sourceAssetId = item.sourceAssetId || item.id;
    const existing = claimsByAsset.get(sourceAssetId);
    if (existing) {
      if (!existing.itemIds.includes(item.id)) {
        existing.itemIds.push(item.id);
      }
      continue;
    }
    const linked = item.sourceAssetId ? assetById.get(item.sourceAssetId) : undefined;
    const evidence = linked?.evidence
      ? {
          docId: linked.evidence.docId,
          blockId: linked.evidence.blockId,
          contentSha256: linked.evidence.contentSha256,
          capturedAt: linked.evidence.capturedAt,
        }
      : null;

    claimsByAsset.set(sourceAssetId, {
      claimId: `urn:nraft:career-claim:${sourceAssetId}`,
      sourceAssetId,
      itemIds: [item.id],
      category: linked?.category || item.section,
      title: linked?.title || item.heading,
      trustTier: linked?.trustTier || 'L1_self',
      privacyTier: linked?.privacyTier || 'public_ready',
      ...(linked ? { assetVersion: linked.version } : {}),
      evidence,
    });
  }

  const isoTimestamp = new Date(template.updatedAt || Date.now()).toISOString();

  return {
    $schema: 'https://raw.githubusercontent.com/jsonresume/resume-schema/v1.0.0/schema.json',
    basics: {
      name: profile?.name?.trim() || '',
      ...(profile?.email?.trim() ? { email: profile.email.trim() } : {}),
      ...(profile?.headline?.trim() || template.jdRequirements?.title?.trim()
        ? { label: profile?.headline?.trim() || template.jdRequirements?.title?.trim() }
        : {}),
      summary: summaryTexts.join('\n'),
      ...(profile?.website?.trim() ? { url: profile.website.trim() } : {}),
      ...(profile?.phone?.trim() ? { phone: profile.phone.trim() } : {}),
      ...(profile?.location?.trim() ? { location: { city: profile.location.trim() } } : {}),
    },
    work,
    projects,
    skills,
    certificates,
    meta: {
      canonical: 'https://nraft.do/plugins/career-asset-vault',
      version: '1.0.0',
      lastModified: isoTimestamp,
      templateId: template.id,
      templateName: template.name,
      targetPlatform: template.targetPlatform,
      layoutVariant: template.layoutVariant,
    },
    'x-nraft-verifiable-claims': {
      '@context': [
        'https://www.w3.org/ns/credentials/v2',
        'https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json',
      ],
      type: ['VerifiableCredential', 'LearningAndEmploymentRecord'],
      issuer: 'urn:nraft:career-asset-vault:self-asserted',
      validFrom: isoTimestamp,
      credentialSubject: {
        id: profile?.email?.trim()
          ? `mailto:${profile.email.trim()}`
          : 'urn:nraft:subject:anonymous',
        ...(profile?.name?.trim() ? { name: profile.name.trim() } : {}),
        claims: Array.from(claimsByAsset.values()),
      },
    },
  };
}
