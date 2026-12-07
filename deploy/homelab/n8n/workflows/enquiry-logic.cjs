// Digital Growth Studio: website-enquiry intake rules.
// Pure JavaScript, no imports, no network, no clock, no randomness: the same enquiry always gives the same answer.
// This exact file (enquiry-logic.cjs) is copied, unchanged, into the "Process enquiries" Code node of enquiry-intake.workflow.json by
// build-workflow.js, and the tests check the two still match. Do not use require/import here: n8n's Code node has none.

const BUDGET_BANDS = ['under-500', '500-1500', '1500-5000', '5000-plus', 'not-sure', 'unspecified'];

const FREE_EMAIL_DOMAINS = [
  'gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.co.uk', 'outlook.com', 'live.com', 'yahoo.com',
  'yahoo.co.uk', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'btinternet.com',
];

// Service interest: the rule with the most matching patterns wins; a tie goes to the earlier rule.
const SERVICE_RULES = [
  { service: 'new-website', patterns: [/\bnew (website|site)\b/, /\b(redesign|relaunch|rebuild|from scratch)\b/, /\bbuild (me |us )?a (website|site)\b/, /\bwebsite build\b/] },
  { service: 'website-fixes', patterns: [/\b(broken|bug|bugs|not loading|error|errors|slow|fix|fixes|hacked|small change|small changes)\b/, /\bupdate (my|our|the) (site|website)\b/] },
  { service: 'online-shop', patterns: [/\b(shop|store|ecommerce|e-commerce|woocommerce|shopify|checkout|products? online)\b/] },
  { service: 'seo', patterns: [/\bseo\b/, /\bgoogle (ranking|rankings|search)\b/, /\bsearch engine\b/, /\bfound on google\b/, /\bshow up on google\b/] },
  { service: 'advertising', patterns: [/\b(ppc|google ads|facebook ads|instagram ads|paid ads|ad campaign|adverts?)\b/] },
  { service: 'automation', patterns: [/\b(automat\w*|workflow|workflows|zapier|n8n)\b/, /\b(follow[- ]?ups?|enquiry handling|enquiries? (are|is) (a mess|lost))\b/, /\b(spreadsheet|spreadsheets)\b/] },
  { service: 'branding', patterns: [/\b(logo|branding|brand identity|rebrand)\b/] },
];

const URGENT_PATTERN = /\b(urgent|urgently|asap|immediately|emergency|today|tomorrow|this week|deadline|site is down|website is down|by friday|by monday)\b/;
const SOON_PATTERN = /\b(soon|this month|next month|few weeks|couple of weeks|before (summer|christmas|the new year)|in the next)\b/;
const SPAM_PATTERN = /\b(backlinks?|casino|crypto|bitcoin|payday|loans?|viagra|guaranteed (rankings?|traffic)|click here|work from home|investment opportunity)\b/;

function clean(value, max) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function normaliseEmail(value) {
  const email = clean(value, 254).toLowerCase();
  const parts = email.split('@');
  if (parts.length !== 2 || parts[0].length > 64) return '';
  if (!/^[a-z0-9_%+-]+(\.[a-z0-9_%+-]+)*$/.test(parts[0])) return '';
  const labels = parts[1].split('.');
  if (labels.length < 2) return '';
  for (let i = 0; i < labels.length; i += 1) {
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(labels[i])) return '';
  }
  return email;
}

// Returns { website (secure address with host and path, or empty), host, unreadable }. Only the scheme and host are lower-cased; a path can be case-sensitive. Query strings and
// fragments are dropped. The address is only ever tidied as text; nothing here fetches it.
function normaliseWebsite(value) {
  const raw = clean(value, 300);
  if (!raw) return { website: '', host: '', unreadable: false };
  let rest = raw.replace(/^https?:\/\//i, '').replace(/^www\./i, '');
  rest = rest.split(/[?#]/)[0];
  const slash = rest.indexOf('/');
  const host = (slash === -1 ? rest : rest.slice(0, slash)).toLowerCase();
  const path = slash === -1 ? '' : rest.slice(slash).replace(/\/+$/, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return { website: '', host: '', unreadable: true };
  return { website: 'https://' + host + path, host: host, unreadable: false };
}

// Budgets are pounds. Accepts the canonical bands, or free text such as "£500-£1,500", "under 500", "5k+".
function normaliseBudget(value) {
  const text = clean(value, 60).toLowerCase().replace(/[£,\s]/g, '');
  if (!text) return { band: 'unspecified', unreadable: false };
  if (BUDGET_BANDS.indexOf(text) !== -1) return { band: text, unreadable: false };
  if (/notsure|noidea|unsure|dontknow|don'tknow|flexible|tbc|openminded/.test(text)) return { band: 'not-sure', unreadable: false };
  if (/(^|[^0-9])-[0-9]/.test(text)) return { band: 'unspecified', unreadable: true };
  const numbers = [];
  const pattern = /(\d+(?:\.\d+)?)(k?)/g;
  let match;
  while ((match = pattern.exec(text)) !== null) numbers.push(parseFloat(match[1]) * (match[2] === 'k' ? 1000 : 1));
  if (numbers.length === 0) return { band: 'unspecified', unreadable: true };
  let amount = Math.max.apply(null, numbers);
  if (/under|less|upto|below|max/.test(text)) amount = Math.min.apply(null, numbers) - 1;
  else if (/over|plus|more|above|\+|from|min/.test(text)) amount = Math.min.apply(null, numbers) + 1;
  let band = '5000-plus';
  if (amount < 500) band = 'under-500';
  else if (amount <= 1500) band = '500-1500';
  else if (amount <= 5000) band = '1500-5000';
  return { band: band, unreadable: false };
}

function classifyService(message) {
  const text = message.toLowerCase();
  let best = { service: 'general-enquiry', matches: 0 };
  for (let i = 0; i < SERVICE_RULES.length; i += 1) {
    let matches = 0;
    for (let j = 0; j < SERVICE_RULES[i].patterns.length; j += 1) {
      if (SERVICE_RULES[i].patterns[j].test(text)) matches += 1;
    }
    if (matches > best.matches) best = { service: SERVICE_RULES[i].service, matches: matches };
  }
  return best;
}

function classifyUrgency(message) {
  const text = message.toLowerCase();
  if (URGENT_PATTERN.test(text)) return 'high';
  if (SOON_PATTERN.test(text)) return 'medium';
  return 'low';
}

function looksLikeSpam(message) {
  const text = message.toLowerCase();
  const links = (text.match(/https?:\/\/|www\./g) || []).length;
  return SPAM_PATTERN.test(text) || links >= 2;
}

const BUDGET_POINTS = { 'under-500': 0, '500-1500': 15, '1500-5000': 30, '5000-plus': 40, 'not-sure': 10, unspecified: 10 };

// Fit score, 0 to 100, from visible rules. Every point is listed in "reasons" so the owner can see why.
function scoreFit(lead) {
  const reasons = [];
  let score = 0;
  function add(points, why) { score += points; reasons.push('+' + points + ' ' + why); }
  add(BUDGET_POINTS[lead.budgetBand], 'budget ' + lead.budgetBand);
  if (lead.websiteHost) add(10, 'has a website');
  if (lead.business) add(10, 'gave a business name');
  const domain = lead.email.split('@')[1];
  if (FREE_EMAIL_DOMAINS.indexOf(domain) === -1) add(10, 'business-style email address');
  if (lead.message.length >= 40) add(10, 'message of 40+ characters');
  if (lead.message.length >= 120) add(5, 'message of 120+ characters');
  if (lead.serviceInterest !== 'general-enquiry') add(10, 'a service we offer is named');
  if (lead.urgency === 'high') add(5, 'urgent');
  return { score: score, reasons: reasons };
}

function fitBand(score) {
  if (score >= 70) return 'strong';
  if (score >= 40) return 'possible';
  return 'weak';
}

// Deterministic 64-bit-ish id from the dedupe key (two 32-bit hashes). Not secure, not meant to be: it only names a lead.
// processEnquiries checks it against the ids already in use and lengthens it if two keys ever collide.
function leadIdFor(key) {
  let h1 = 5381;
  let h2 = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    const code = key.charCodeAt(i);
    h1 = ((h1 * 33) ^ code) >>> 0;
    h2 = Math.imul(h2 ^ code, 16777619) >>> 0;
  }
  return 'lead-' + ('00000000' + h1.toString(16)).slice(-8) + ('00000000' + h2.toString(16)).slice(-8);
}

// rawList: array of objects with name, email, business, website, message, budget (and an optional "ref").
// known: map of dedupe key -> leadId already stored (it is not changed; new keys come back in newKnown).
// slots: how many more leads may be stored (default: no limit). A lead beyond that gets the status
// 'not_stored_cap_reached' and none of its keys enter newKnown, so storing and de-duplicating stay in step.
// Returns { results, newKnown, summary }.
function processEnquiries(rawList, known, slots) {
  let slotsLeft = typeof slots === 'number' ? slots : Infinity;
  const usedIds = {};
  Object.keys(known || {}).forEach(function (key) { usedIds[known[key]] = true; });
  const seen = Object.assign({}, known || {});
  const newKnown = {};
  const results = [];
  const summary = { received: 0, new: 0, duplicate: 0, rejected: 0, spam: 0, not_stored_cap_reached: 0 };
  const list = Array.isArray(rawList) ? rawList : [];
  for (let index = 0; index < list.length; index += 1) {
    const raw = list[index] && typeof list[index] === 'object' ? list[index] : {};
    const ref = clean(raw.ref !== undefined ? raw.ref : raw.id, 40);
    summary.received += 1;

    const name = clean(raw.name, 100);
    const email = normaliseEmail(raw.email);
    const business = clean(raw.business, 120);
    const message = clean(raw.message, 2000);
    const website = normaliseWebsite(raw.website);
    const budget = normaliseBudget(raw.budget !== undefined ? raw.budget : raw.budgetBand);

    const errors = [];
    if (name.length < 2) errors.push('name-missing');
    if (!email) errors.push('email-invalid');
    if (message.length < 10) errors.push('message-too-short');
    if (errors.length > 0) {
      summary.rejected += 1;
      results.push({ status: 'rejected', ref: ref, errors: errors });
      continue;
    }

    const warnings = [];
    if (website.unreadable) warnings.push('website-unreadable');
    if (budget.unreadable) warnings.push('budget-unreadable');

    if (looksLikeSpam(message)) {
      summary.spam += 1;
      results.push({ status: 'spam', ref: ref, email: email, reason: 'spam-wording-or-many-links' });
      continue;
    }

    const emailKey = 'e:' + email;
    const siteKey = website.host ? 'w:' + website.host + '|' + name.toLowerCase() : '';
    let matchedOn = '';
    let duplicateOf = '';
    if (seen[emailKey]) { matchedOn = 'email'; duplicateOf = seen[emailKey]; }
    else if (siteKey && seen[siteKey]) { matchedOn = 'website-and-name'; duplicateOf = seen[siteKey]; }
    if (duplicateOf) {
      // Remember an alternate address that matched through website and name, so it is found by email next time.
      if (matchedOn !== 'email') { seen[emailKey] = duplicateOf; newKnown[emailKey] = duplicateOf; }
      summary.duplicate += 1;
      results.push({ status: 'duplicate', ref: ref, email: email, duplicateOf: duplicateOf, matchedOn: matchedOn });
      continue;
    }

    if (slotsLeft < 1) {
      summary.not_stored_cap_reached += 1;
      results.push({ status: 'not_stored_cap_reached', ref: ref, email: email });
      continue;
    }
    slotsLeft -= 1;
    let leadId = leadIdFor(emailKey);
    for (let attempt = 2; usedIds[leadId]; attempt += 1) leadId = leadIdFor(emailKey) + '-' + attempt;
    usedIds[leadId] = true;
    const service = classifyService(message);
    const lead = {
      status: 'new',
      leadId: leadId,
      ref: ref,
      name: name,
      email: email,
      business: business,
      website: website.website,
      websiteHost: website.host,
      message: message,
      budgetBand: budget.band,
      serviceInterest: service.service,
      serviceMatches: service.matches,
      urgency: classifyUrgency(message),
      warnings: warnings,
    };
    const fit = scoreFit(lead);
    lead.fitScore = fit.score;
    lead.fitBand = fitBand(fit.score);
    lead.fitReasons = fit.reasons;
    seen[emailKey] = lead.leadId;
    newKnown[emailKey] = lead.leadId;
    if (siteKey) { seen[siteKey] = lead.leadId; newKnown[siteKey] = lead.leadId; }
    summary.new += 1;
    results.push(lead);
  }
  return { results: results, newKnown: newKnown, summary: summary };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { processEnquiries, normaliseEmail, normaliseWebsite, normaliseBudget, classifyService, classifyUrgency, scoreFit, fitBand, leadIdFor };
}
