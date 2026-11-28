export const DEFAULT_MOTION_THRESHOLDS = Object.freeze({
  triggerJaccard: 0.75,
  channelJaccard: 0.75,
  maskIou: 0.65,
  coverageDifference: 0.15,
  meaningfulCoverage: 0.05,
  repetitionRate: 0.3,
});

const clamp = value => Math.max(0, Math.min(1, value));

function uniqueStrings(value) {
  return Array.isArray(value)
    ? [...new Set(value.filter(item => typeof item === 'string' && item.length > 0))].sort()
    : [];
}

function jaccard(left, right) {
  const a = new Set(uniqueStrings(left));
  const b = new Set(uniqueStrings(right));
  if (a.size === 0 || b.size === 0) return null;
  const intersection = [...a].filter(value => b.has(value)).length;
  return intersection / new Set([...a, ...b]).size;
}

function validateMask(mask) {
  if (!mask || !Number.isInteger(mask.width) || !Number.isInteger(mask.height)) return null;
  if (mask.width <= 0 || mask.height <= 0 || !Array.isArray(mask.cells)) return null;
  if (mask.cells.length !== mask.width * mask.height) return null;
  return {
    width: mask.width,
    height: mask.height,
    cells: mask.cells.map(value => value ? 1 : 0),
  };
}

function activeBounds(mask) {
  let minX = mask.width;
  let minY = mask.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < mask.height; y += 1) {
    for (let x = 0; x < mask.width; x += 1) {
      if (!mask.cells[y * mask.width + x]) continue;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return maxX < 0 ? null : { minX, minY, maxX, maxY };
}

export function normalizeDynamicMask(value, width = 16, height = 16) {
  const mask = validateMask(value);
  const bounds = mask && activeBounds(mask);
  if (!mask || !bounds) return null;
  const sourceWidth = bounds.maxX - bounds.minX + 1;
  const sourceHeight = bounds.maxY - bounds.minY + 1;
  const scale = Math.min(width / sourceWidth, height / sourceHeight);
  const targetWidth = Math.max(1, Math.round(sourceWidth * scale));
  const targetHeight = Math.max(1, Math.round(sourceHeight * scale));
  const offsetX = Math.floor((width - targetWidth) / 2);
  const offsetY = Math.floor((height - targetHeight) / 2);
  const cells = Array.from({ length: width * height }, (_, index) => {
    const targetX = index % width;
    const targetY = Math.floor(index / width);
    if (targetX < offsetX || targetX >= offsetX + targetWidth || targetY < offsetY || targetY >= offsetY + targetHeight) return 0;
    const sourceX = bounds.minX + Math.min(sourceWidth - 1, Math.floor((targetX - offsetX) * sourceWidth / targetWidth));
    const sourceY = bounds.minY + Math.min(sourceHeight - 1, Math.floor((targetY - offsetY) * sourceHeight / targetHeight));
    return mask.cells[sourceY * mask.width + sourceX];
  });
  return { width, height, cells };
}

function maskIou(left, right) {
  const a = normalizeDynamicMask(left);
  const b = normalizeDynamicMask(right);
  if (!a || !b) return null;
  let intersection = 0;
  let union = 0;
  for (let index = 0; index < a.cells.length; index += 1) {
    if (a.cells[index] || b.cells[index]) union += 1;
    if (a.cells[index] && b.cells[index]) intersection += 1;
  }
  return union === 0 ? null : intersection / union;
}

export function buildDynamicMask(frames, imageWidth, imageHeight, options = {}) {
  const gridWidth = options.gridWidth ?? 32;
  const gridHeight = options.gridHeight ?? 18;
  const pixelThreshold = options.pixelThreshold ?? 18;
  const activePixelRatio = options.activePixelRatio ?? 0.12;
  const expectedLength = imageWidth * imageHeight;
  if (!Array.isArray(frames) || frames.length < 2 || !frames.every(frame => frame?.length === expectedLength)) {
    throw new TypeError('At least two equally sized grayscale frames are required.');
  }
  if (![imageWidth, imageHeight, gridWidth, gridHeight].every(Number.isInteger) || imageWidth <= 0 || imageHeight <= 0 || gridWidth <= 0 || gridHeight <= 0) {
    throw new TypeError('Image and grid dimensions must be positive integers.');
  }

  const changed = new Uint8Array(expectedLength);
  for (let index = 0; index < expectedLength; index += 1) {
    let low = 255;
    let high = 0;
    for (const frame of frames) {
      low = Math.min(low, frame[index]);
      high = Math.max(high, frame[index]);
    }
    changed[index] = high - low >= pixelThreshold ? 1 : 0;
  }

  const cells = [];
  for (let gridY = 0; gridY < gridHeight; gridY += 1) {
    const startY = Math.floor(gridY * imageHeight / gridHeight);
    const endY = Math.max(startY + 1, Math.floor((gridY + 1) * imageHeight / gridHeight));
    for (let gridX = 0; gridX < gridWidth; gridX += 1) {
      const startX = Math.floor(gridX * imageWidth / gridWidth);
      const endX = Math.max(startX + 1, Math.floor((gridX + 1) * imageWidth / gridWidth));
      let active = 0;
      let total = 0;
      for (let y = startY; y < Math.min(endY, imageHeight); y += 1) {
        for (let x = startX; x < Math.min(endX, imageWidth); x += 1) {
          active += changed[y * imageWidth + x];
          total += 1;
        }
      }
      cells.push(total > 0 && active / total >= activePixelRatio ? 1 : 0);
    }
  }
  const coverage = clamp(cells.reduce((sum, value) => sum + value, 0) / cells.length);
  return { width: gridWidth, height: gridHeight, cells, coverage, meaningful: coverage > 0 };
}

function invalidFingerprint(value, threshold) {
  if (!value || value.status !== 'observed') return 'runtime evidence is missing';
  if (!validateMask(value.mask) || !activeBounds(validateMask(value.mask))) return 'dynamic mask is missing';
  if (!Number.isFinite(value.coverage) || value.coverage < threshold.meaningfulCoverage) return 'motion coverage is below the meaningful threshold';
  if (uniqueStrings(value.triggers).length === 0) return 'observed triggers are missing';
  if (typeof value.dominantTrigger !== 'string' || !uniqueStrings(value.triggers).includes(value.dominantTrigger)) return 'dominant observed trigger is missing';
  if (uniqueStrings(value.channels).length === 0) return 'observed animation channels are missing';
  return null;
}

export function compareMotionFingerprints(left, right, options = {}) {
  const threshold = { ...DEFAULT_MOTION_THRESHOLDS, ...options };
  const leftIssue = invalidFingerprint(left, threshold);
  const rightIssue = invalidFingerprint(right, threshold);
  if (leftIssue || rightIssue) {
    return { status: 'unknown', reasons: [leftIssue, rightIssue].filter(Boolean) };
  }
  const metrics = {
    triggerJaccard: jaccard(left.triggers, right.triggers),
    dominantTriggerMatches: left.dominantTrigger === right.dominantTrigger,
    channelJaccard: jaccard(left.channels, right.channels),
    maskIou: maskIou(left.mask, right.mask),
    coverageDifference: Math.abs(left.coverage - right.coverage),
    loopingMatches: typeof left.looping === 'boolean' && typeof right.looping === 'boolean'
      ? left.looping === right.looping
      : null,
  };
  if ([metrics.triggerJaccard, metrics.channelJaccard, metrics.maskIou].some(value => value === null)) {
    return { status: 'unknown', reasons: ['runtime comparison metrics are incomplete'], metrics };
  }
  const duplicate = metrics.dominantTriggerMatches
    && metrics.channelJaccard >= threshold.channelJaccard
    && metrics.maskIou >= threshold.maskIou
    && metrics.coverageDifference <= threshold.coverageDifference
    && metrics.loopingMatches !== false;
  return { status: duplicate ? 'duplicate' : 'distinct', metrics };
}

function connectedGroups(pairs) {
  const adjacency = new Map();
  for (const pair of pairs) {
    if (!adjacency.has(pair.left)) adjacency.set(pair.left, new Set());
    if (!adjacency.has(pair.right)) adjacency.set(pair.right, new Set());
    adjacency.get(pair.left).add(pair.right);
    adjacency.get(pair.right).add(pair.left);
  }
  const visited = new Set();
  const groups = [];
  for (const id of adjacency.keys()) {
    if (visited.has(id)) continue;
    const stack = [id];
    const group = [];
    while (stack.length > 0) {
      const current = stack.pop();
      if (visited.has(current)) continue;
      visited.add(current);
      group.push(current);
      stack.push(...(adjacency.get(current) ?? []));
    }
    groups.push(group.sort());
  }
  return groups;
}

function validateVisualReview(cases, audits, review, threshold) {
  const result = { schemaVersion: 1, complete: false, status: review ? 'invalid' : 'missing', expectedPairs: 120, reviewedPairs: 0, reasons: [], duplicatePairs: [] };
  const reject = reason => ({ ...result, reasons: [reason] });
  const text = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 600;
  const references = (values, allowed, minimum = 1) => Array.isArray(values) && values.length >= minimum && new Set(values).size === values.length && values.every(value => typeof value === 'string' && allowed.includes(value));
  if (!review) return reject('Complete visual review has not been supplied; automatic similarity is candidate screening only.');
  if (review.schemaVersion !== 1 || review.reviewer !== 'assistant-visual-review') return reject('Visual review protocol version or reviewer is invalid.');
  result.reviewer = review.reviewer;
  const byId = new Map(audits.map(audit => [audit.id, audit]));
  const ids = new Set(cases.map(item => item.id));
  if (cases.length !== 16 || ids.size !== 16 || !Array.isArray(review.pages) || review.pages.length !== 16) return reject('Visual review must bind all 16 planned pages.');
  const pages = new Map();
  for (const page of review.pages) {
    const audit = byId.get(page?.id);
    if (!ids.has(page?.id) || pages.has(page.id) || audit?.status !== 'observed' || invalidFingerprint(audit.fingerprint, threshold)) return reject('A reviewed page is unknown, repeated or has not passed runtime observation.');
    if (!/^[a-f0-9]{64}$/.test(audit.htmlSha256 || '') || page.htmlSha256 !== audit.htmlSha256) return reject('A reviewed page HTML hash does not match the HTML actually audited.');
    if (!['mechanism', 'trajectory', 'trigger', 'orchestration'].every(key => text(page.motion?.[key]))) return reject('A reviewed page is missing observable motion, trajectory, trigger or timing.');
    if (!references(page.evidence?.screenshots, audit.evidence?.screenshots || [], 2) || !text(page.evidence?.interaction) || page.evidence.interaction !== audit.evidence?.interaction) return reject('A reviewed page is missing bound screenshot or interaction evidence.');
    pages.set(page.id, page);
  }
  if (!Array.isArray(review.pairs) || review.pairs.length !== 120) return reject('Visual review must contain all 120 unordered page pairs.');
  const seen = new Set(); let uncertain = false;
  for (const pair of review.pairs) {
    const left = pages.get(pair?.left); const right = pages.get(pair?.right);
    if (!left || !right || pair.left === pair.right) return reject('A visual comparison references an unknown page or itself.');
    const key = JSON.stringify([pair.left, pair.right].sort());
    if (seen.has(key)) return reject('A visual comparison pair is repeated.');
    seen.add(key);
    if (pair.leftHtmlSha256 !== left.htmlSha256 || pair.rightHtmlSha256 !== right.htmlSha256) return reject('A visual comparison HTML hash does not match its reviewed page.');
    if (!['duplicate', 'distinct', 'uncertain'].includes(pair.decision) || !text(pair.reason)) return reject('A visual comparison needs a supported decision and observable reason.');
    const allowed = page => [...page.evidence.screenshots, page.evidence.interaction];
    if (!references(pair.leftEvidence, allowed(left)) || !references(pair.rightEvidence, allowed(right))) return reject('A visual comparison is missing bound evidence for either page.');
    result.reviewedPairs++;
    uncertain ||= pair.decision === 'uncertain';
    if (pair.decision === 'duplicate') result.duplicatePairs.push({ left: pair.left, right: pair.right, reason: pair.reason, leftEvidence: pair.leftEvidence, rightEvidence: pair.rightEvidence });
  }
  if (uncertain) return { ...result, status: 'uncertain', reasons: ['At least one visual comparison remains uncertain.'] };
  return { ...result, complete: true, status: 'complete' };
}

export function summarizeMotionBatch(cases, audits, options = {}) {
  const { visualReview: review, ...thresholdOptions } = options;
  const threshold = { ...DEFAULT_MOTION_THRESHOLDS, ...thresholdOptions };
  const byId = new Map(audits.map(item => [item.id, item.fingerprint]));
  const failed = new Set(audits.filter(item => item.status === 'failed').map(item => item.id));
  const observed = cases
    .map(item => ({ id: item.id, fingerprint: byId.get(item.id) }))
    .filter(item => !failed.has(item.id) && !invalidFingerprint(item.fingerprint, threshold));
  const duplicatePairs = [];
  for (let leftIndex = 0; leftIndex < observed.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < observed.length; rightIndex += 1) {
      const left = observed[leftIndex];
      const right = observed[rightIndex];
      const comparison = compareMotionFingerprints(left.fingerprint, right.fingerprint, threshold);
      if (comparison.status === 'duplicate') {
        duplicatePairs.push({ left: left.id, right: right.id, metrics: comparison.metrics });
      }
    }
  }
  const participants = [...new Set(duplicatePairs.flatMap(pair => [pair.left, pair.right]))].sort();
  const totalPlanned = cases.length;
  const audited = observed.length;
  const complete = totalPlanned === 16 && new Set(cases.map(item => item.id)).size === 16 && audited === totalPlanned;
  const { duplicatePairs: reviewedDuplicates, ...visualReview } = validateVisualReview(cases, audits, review, threshold);
  const reviewed = complete && visualReview.complete;
  const actualPairs = reviewed ? reviewedDuplicates : [];
  const actualParticipants = [...new Set(actualPairs.flatMap(pair => [pair.left, pair.right]))].sort();
  const repetitionRate = reviewed ? actualParticipants.length / totalPlanned : null;
  const passed = reviewed && repetitionRate <= threshold.repetitionRate;
  return {
    totalPlanned,
    audited,
    unknownCount: totalPlanned - audited,
    candidateScreening: {
      metric: 'automatic similarity candidate screening: candidate participant pages / all 16 planned pages; not actual motion repetition',
      participantCount: participants.length,
      participants,
      duplicatePairs,
      duplicateGroups: connectedGroups(duplicatePairs),
      candidateRate: complete ? participants.length / totalPlanned : null,
    },
    participantCount: reviewed ? actualParticipants.length : null,
    participants: actualParticipants,
    duplicatePairs: actualPairs,
    duplicateGroups: connectedGroups(actualPairs),
    visualReview,
    repetitionRate,
    threshold: threshold.repetitionRate,
    verdict: complete ? (reviewed ? (passed ? 'pass' : 'fail') : 'needs_visual_review') : 'unknown',
    passed,
  };
}
