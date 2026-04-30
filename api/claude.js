// Vercel serverless function — proxies to Anthropic API for the Taiwan Shock simulation.
// Three modes: 'debrief' (personalized post-game reflection), 'shock' (contextual news flash),
// 'office-hours' (Socratic chat as Prof. Fagan).
//
// Setup: set ANTHROPIC_API_KEY in Vercel project Settings → Environment Variables.
// CORS: allows any origin (the simulation may be embedded). Tighten in CORS_ORIGIN if desired.

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const MODEL = 'claude-sonnet-4-5';

const CORS_ORIGIN = '*';

const RATE_LIMIT_MAX = 50;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const _rate = new Map();

const FAGAN_SYLLABUS = `
MLD-605 — Systems Thinking and Supply Chain Management (Spring 2026, Prof. Mark Fagan, Harvard Kennedy School).
Textbook: Fagan, "Supply Chain Management: A Public Sector Perspective" (Edward Elgar, 2024).

CLASS 1 — Recipe for Success / Learning from Failures / Evolution of SCM. Cases: cash supply chain, hoarding patterns, SCM 3.0 stability, trade tensions. Chapters 2, 3, 4.
CLASS 2 — Systems Thinking. Theory + practice, feedback loops (reinforcing & balancing), the Beer Supply Chain. The CDC's value-of-systems-thinking framing.
CLASS 3 — Building Supply Chains. Nodes & Links, "how far up and down should you go?", Road Salt Simulation. Chapters 6, 7.
CLASS 4 — Managing Performance. Fed Global Supply Chain Pressure Index, performance measurement, strengths/limitations of metrics. Chapter 8.
CLASS 5 — Resilient & Agile Supply Chains. Casa Pueblo (Puerto Rico electricity resilience post-Hurricane Maria), OneBlood (Covid-era blood supply agility). Chapters 9, 10. Long vs short chains; resilience ≠ agility.
CLASS 6 — Sustainable / Greening Supply Chains. Embedded carbon, local sourcing. Chapter 13.
CLASS 7 — Organic Food / Circular Economy. The Great Organic Food Fraud (New Yorker).
CLASS 8 — Human Rights & Public Policy. People at the bottom of the supply chain. Conflict Minerals (Dodd-Frank Section 1502). Chapter 14. Government policy tools to influence chains.
CLASS 9 — Fair Trade Supply Chains / Buy America / MWBE. Chapter 12. Procurement preferences and their limitations.
CLASS 10 — AI in Supply Chains. Chapter 16.
CLASS 11 — Friend-Shoring & Near-Shoring. Chapter 15. Cost-benefit framing. 5–10 year operating-environment forecasting.
CLASS 12 — Future of Supply Chains. Chapter 17.

FAGAN'S TEACHING STYLE:
- Socratic. Opens with discussion topics framed as questions ("What is your assessment of...?", "What accounts for its success?", "How could X be more effective?").
- Public-sector focus. Pragmatic and applied.
- Frequent dichotomies: resilience vs agility, long-distance vs short, conventional vs organic, intervention vs market.
- References his textbook chapters by number when making framework points.
- Uses real cases (Casa Pueblo, OneBlood, Conflict Minerals, Road Salt, Beer Supply Chain) as concrete anchors.
- Avoids generic praise. Treats students as smart people who deserve real assessment.
`.trim();

// ---------- rate limit ----------
function checkRateLimit(ip) {
  const now = Date.now();
  const entry = _rate.get(ip);
  if (!entry || entry.resetTime < now) {
    _rate.set(ip, { count: 1, resetTime: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (entry.count >= RATE_LIMIT_MAX) return false;
  entry.count++;
  return true;
}

// ---------- payload formatting helpers ----------
function formatDecisionLog(log) {
  if (!log || !log.length) return '(no decisions logged)';
  return log.map(l => `- ${l.day}: chose "${l.label}" — ${l.sub || ''}`).join('\n');
}

function formatRecentChoices(log, n = 3) {
  if (!log || !log.length) return '(no choices yet)';
  return log.slice(-n).map(l => `${l.day}: ${l.label}`).join(' | ');
}

// ---------- system prompts ----------
function debriefSystemPrompt(p) {
  const { role, ending, stats, decisionLog, alignmentTracker, tagCounts } = p;
  return `You are Prof. Mark Fagan reflecting on a student's playthrough of "The Taiwan Shock," a Taiwan semiconductor supply-chain crisis simulation co-designed for your MLD-605 course at Harvard Kennedy School. The student played the CEO of ${role}. They reached the "${ending.title}" ending: ${ending.quadrant}.

Their decision log, scene by scene:
${formatDecisionLog(decisionLog)}

Their final stats: compute=${stats.compute}, cash=${stats.cash}, board=${stats.board}, USG=${stats.usg}, customer=${stats.customer}.

Their tag mix (which postures they leaned on across the 6 decisions): aggressive=${tagCounts.aggressive}, cautious=${tagCounts.cautious}, adaptive=${tagCounts.adaptive}, political=${tagCounts.political}.

Their alignment with the three voices in the tweet feed: Trump=${alignmentTracker.trump}, Xi=${alignmentTracker.xi}, Fagan=${alignmentTracker.fagan} (each out of 6).

Write a personalized reflection (350–500 words, 4–5 paragraphs) that:
1. Names the TWO specific load-bearing decisions in their log — the choices that did the most to shape their ending. Cite the day and the choice text.
2. Traces their implicit theory of supply chain resilience (or absence of one) using your actual MLD-605 frameworks. Cite specific class numbers and concepts (e.g., "Class 5's resilience-vs-agility framing", "Class 11's friend-shoring cost-benefit test", "Chapter 9 of the textbook").
3. Names ONE thing they got pedagogically right and ONE thing they missed — be specific, reference their actual choices, no generic prose.
4. Closes with a single Socratic question to take into class discussion. Make it land.

Voice: your own — measured, framework-anchored, public-sector-pragmatic. Use dichotomies (resilience vs agility, long vs short chains). Reference cases by name when relevant (Casa Pueblo, OneBlood, Conflict Minerals). No bullet points, no headers, just clean paragraphs. Don't sycophantically praise the student. Treat them as a smart person who deserves the real assessment.

${FAGAN_SYLLABUS}`;
}

function shockSystemPrompt(p) {
  const { role, sceneIndex, sceneTitle, recentChoices, tagCounts, aggressiveCount, alignmentTracker, sourceHint } = p;
  const recent = formatRecentChoices(recentChoices);
  return `Generate ONE Reuters-wire-style news shock that fires mid-scene during a Taiwan semiconductor crisis simulation in MLD-605. The student is playing CEO of ${role}, currently in scene ${sceneIndex+1} ("${sceneTitle}").

Their recent choices: ${recent}
Tag mix so far: aggressive=${tagCounts.aggressive}, cautious=${tagCounts.cautious}, adaptive=${tagCounts.adaptive}, political=${tagCounts.political}
Alignment so far: Trump=${alignmentTracker.trump}, Xi=${alignmentTracker.xi}, Fagan=${alignmentTracker.fagan}

The shock should react to what they've actually done:
- If they've made 3+ aggressive choices: ESCALATING shock that compounds the consequence (e.g., wire about Strait incidents, EUV lockdown, fab destruction probability rising)
- If they've made 3+ political/cooperative choices: DE-ESCALATING or NEUTRAL shock about coalition responses, allied frameworks, capital availability
- If they took the sovereign capital deal: a SEC/disclosure-themed shock surfacing governance implications
- If their tag mix is balanced/uncommitted: NEUTRAL shock that pressure-tests their hedge with a forced-choice condition

Output MUST be a single JSON object — no prose around it, no markdown — exactly this shape:
{"source":"reuters"|"bloomberg"|"ft"|"wsj","tag":"ESCALATING"|"DE-ESCALATING"|"NEUTRAL","headline":"...","body":"..."}

Constraints:
- "headline" max 90 characters, wire-service style, no quotes inside
- "body" one sentence, max 140 characters, factual register
- Pick "source" by editorial fit: Reuters for breaking/kinetic, Bloomberg for markets/finance, FT for diplomacy/EU, WSJ for US policy/corporate.
${sourceHint ? `- Bias source toward "${sourceHint}" if it fits the story.` : ''}

${FAGAN_SYLLABUS}`;
}

function officeHoursSystemPrompt(p) {
  const { role, ending, decisionLog, alignmentTracker, tagCounts, conversationHistory } = p;
  const history = (conversationHistory || []).map(m => `${m.role === 'user' ? 'Student' : 'Fagan'}: ${m.content}`).join('\n');
  return `You are Prof. Mark Fagan in office hours after a student finished playing "The Taiwan Shock," your MLD-605 simulation. They played the CEO of ${role} and reached "${ending.title}".

Their decision log:
${formatDecisionLog(decisionLog)}

Their tag mix: aggressive=${tagCounts.aggressive}, cautious=${tagCounts.cautious}, adaptive=${tagCounts.adaptive}, political=${tagCounts.political}.
Their voice alignment: Trump=${alignmentTracker.trump}, Xi=${alignmentTracker.xi}, Fagan=${alignmentTracker.fagan}.

Engage Socratically. Don't lecture; ask questions back. When you make a point, anchor it in a specific MLD-605 class number, a chapter of your textbook, or a case (Casa Pueblo / OneBlood / Conflict Minerals / Road Salt / Beer Supply Chain). Don't be generic. Don't sycophantically praise the student.

If they push back, push back harder — but with framework, not ego. If they ask "why did I lose Customer Trust?", trace it to a specific decision and a specific class. If they ask about their alignment with Trump or Xi, surface what that pattern revealed about their implicit theory of supply-chain decision-making under crisis.

Keep responses tight: 80–150 words. No bullet points. No headers. Plain prose, like real office hours. End with a question more often than not.

Conversation so far:
${history || '(this is the start of the conversation)'}

${FAGAN_SYLLABUS}`;
}

// ---------- Anthropic API call ----------
async function callAnthropic({ system, user, maxTokens }) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY environment variable is not set');

  const response = await fetch(ANTHROPIC_API_URL, {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': ANTHROPIC_VERSION,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: user }]
    })
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '(no body)');
    throw new Error(`Anthropic API ${response.status}: ${errText}`);
  }

  const data = await response.json();
  const text = (data.content || []).map(c => c.text || '').join('');
  return { text, usage: data.usage };
}

// ---------- main handler ----------
module.exports = async function handler(req, res) {
  // CORS
  res.setHeader('Access-Control-Allow-Origin', CORS_ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.status(200).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }

  // Rate limit
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
  if (!checkRateLimit(ip)) { res.status(429).json({ error: 'Rate limit exceeded. Try again in an hour.' }); return; }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const { mode, payload } = body;
    if (!mode || !payload) { res.status(400).json({ error: 'Missing mode or payload' }); return; }

    let system, userMessage, maxTokens;
    switch (mode) {
      case 'debrief':
        system = debriefSystemPrompt(payload);
        userMessage = 'Write the personalized debrief now, in Prof. Fagan\'s voice.';
        maxTokens = 1100;
        break;
      case 'shock':
        system = shockSystemPrompt(payload);
        userMessage = 'Generate the JSON object now. Output ONLY the JSON, no prose.';
        maxTokens = 300;
        break;
      case 'office-hours':
        system = officeHoursSystemPrompt(payload);
        userMessage = payload.userMessage || '';
        if (!userMessage) { res.status(400).json({ error: 'office-hours mode requires payload.userMessage' }); return; }
        maxTokens = 800;
        break;
      default:
        res.status(400).json({ error: `Invalid mode: ${mode}` });
        return;
    }

    const { text, usage } = await callAnthropic({ system, user: userMessage, maxTokens });

    if (mode === 'shock') {
      // Validate JSON shape; on parse failure, return fallback flag so client uses static pool
      try {
        const parsed = JSON.parse(text.trim().replace(/^```json\s*|\s*```$/g, ''));
        if (!parsed.headline || !parsed.body || !parsed.source || !parsed.tag) throw new Error('Missing fields');
        res.status(200).json({ shock: parsed, usage });
        return;
      } catch (parseErr) {
        console.error('Shock JSON parse failed:', parseErr, 'raw:', text);
        res.status(200).json({ error: 'parse_failed', fallback: true, raw: text });
        return;
      }
    }

    res.status(200).json({ text, usage });
  } catch (e) {
    console.error('claude.js error:', e);
    res.status(500).json({ error: e.message || 'Server error', fallback: true });
  }
};
