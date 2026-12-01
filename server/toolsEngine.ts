import dns from 'dns/promises';
import net from 'net';
import { db, newId, nowIso } from './db.ts';

export const SUPPORTED_CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AUD', 'CAD', 'AED', 'SGD'];

export interface ToolField {
  key: string;
  label: string;
  type: string;
  default: unknown;
  options?: string[];
  min?: number;
  max?: number;
  step?: number;
  domain?: string;
  stage?: number;
}

export interface ToolDefinition {
  id: string;
  title: string;
  description: string;
  category: string;
  hub: 'free' | 'roi' | 'both';
  kind: 'financial_scenario' | 'self_reported_estimate' | 'api_observed' | 'site_heuristic';
  provider?: string;
  icon?: string;
  featured?: boolean;
  methodologyVersion: string;
  fields: ToolField[];
}

const num = (key: string, label: string, def: number, extra: Partial<ToolField> = {}): ToolField => ({
  key,
  label,
  type: 'number',
  default: def,
  min: 0,
  ...extra,
});
const pct = (key: string, label: string, def: number, extra: Partial<ToolField> = {}): ToolField => ({
  key,
  label,
  type: 'number',
  default: def,
  min: 0,
  max: 100,
  ...extra,
});
const txt = (key: string, label: string, def = '', extra: Partial<ToolField> = {}): ToolField => ({
  key,
  label,
  type: 'text',
  default: def,
  ...extra,
});
const sel = (key: string, label: string, options: string[], def = options[0]): ToolField => ({
  key,
  label,
  type: 'select',
  options,
  default: def,
});
const scale = (key: string, label: string, domain: string, stage?: number): ToolField => ({
  key,
  label,
  type: 'select',
  options: ['unanswered', '0', '1', '2', '3', '4', 'na'],
  default: 'unanswered',
  domain,
  ...(stage !== undefined ? { stage } : {}),
});

const AI_READINESS_QUESTIONS = [
  { key: 'data_quality', label: 'How complete and reliable is your business data?', domain: 'Data', stage: 1 },
  { key: 'data_access', label: 'Can authorised staff find and use the data they need?', domain: 'Data', stage: 1 },
  { key: 'process_documented', label: 'Are repeatable processes documented?', domain: 'Process', stage: 2 },
  { key: 'automation_adoption', label: 'Are automations measured and maintained?', domain: 'Process', stage: 2 },
  { key: 'team_skills', label: 'Can your team evaluate and use AI tools safely?', domain: 'Skills', stage: 3 },
  { key: 'training', label: 'Does the team have time and support for AI training?', domain: 'Skills', stage: 3 },
  { key: 'privacy', label: 'Do you have data privacy and access controls?', domain: 'Governance', stage: 4 },
  { key: 'accountability', label: 'Is someone accountable for reviewing AI outputs?', domain: 'Governance', stage: 4 },
  { key: 'goals', label: 'Are your use cases tied to measurable business goals?', domain: 'Use Cases', stage: 4 },
  { key: 'measurement', label: 'Can you measure the costs and outcomes of a pilot?', domain: 'Use Cases', stage: 4 },
];

const ROI_BASE_FIELDS: ToolField[] = [
  num('leads', 'Leads per month', 100),
  pct('conversion', 'Current conversion (%)', 5),
  pct('targetConversion', 'Scenario conversion (%)', 6),
  num('saleValue', 'Average sale value', 10000),
  pct('margin', 'Gross margin (%)', 40),
  num('laborSavings', 'Monthly labour savings', 0),
  num('operatingCosts', 'Monthly additional operating cost', 1000),
  num('setupCost', 'One-time setup cost', 5000),
];

const WHATSAPP_FIELDS: ToolField[] = [
  num('leads', 'Leads per month', 500),
  pct('conversion', 'Baseline conversion (%)', 3),
  pct('targetConversion', 'Scenario conversion (%)', 4),
  num('saleValue', 'Average order value', 2000),
  pct('margin', 'Gross margin (%)', 35),
  num('messages', 'Messages per month', 1500),
  num('messageCost', 'Provider cost per message', 0.5),
  num('platformCost', 'Monthly platform fee', 1000),
  num('oversightCost', 'Monthly human oversight cost', 500),
  num('setupCost', 'One-time setup cost', 3000),
];

const AUTOMATION_BASE_FIELDS: ToolField[] = [
  num('employees', 'People involved', 5, { max: 100000, step: 1 }),
  num('hoursPerWeek', 'Relevant hours per person / week', 10, { max: 168 }),
  num('hourlyCost', 'Loaded labour cost / hour', 500),
  pct('automation', 'Task coverage (%)', 50),
  pct('review', 'Review effort (% of covered hours)', 20),
  num('softwareCost', 'Monthly software cost', 2000),
  num('maintenanceCost', 'Monthly maintenance / errors cost', 1000),
  num('setupCost', 'One-time setup cost', 10000),
];

export const DEFAULT_TOOLS: ToolDefinition[] = [
  {
    id: 'ai_readiness',
    title: 'AI Readiness Assessment',
    description: 'Understand your data, processes, skills, governance and practical AI opportunities.',
    category: 'AI & Automation',
    hub: 'free',
    kind: 'self_reported_estimate',
    icon: 'sparkles',
    featured: true,
    methodologyVersion: '1.0.0',
    fields: [
      txt('industry', 'Industry', ''),
      num('staff', 'Staff count', 1, { min: 1, max: 100000, step: 1 }),
      txt('existingTools', 'Existing business tools', ''),
      txt('businessGoals', 'Your business goals', ''),
      ...AI_READINESS_QUESTIONS.map((q) => scale(q.key, q.label, q.domain, q.stage)),
    ],
  },
  {
    id: 'website_grader',
    title: 'Website Grader',
    description: 'Measure a public page with Google Lighthouse laboratory diagnostics.',
    category: 'Website & SEO',
    hub: 'free',
    kind: 'api_observed',
    provider: 'pagespeed',
    icon: 'globe',
    featured: true,
    methodologyVersion: '1.0.0',
    fields: [
      txt('url', 'Public website URL', 'https://example.com', { type: 'url' }),
      sel('device', 'Device', ['mobile', 'desktop']),
      sel('language', 'Report language', ['en', 'hi']),
    ],
  },
  {
    id: 'seo_aeo_audit',
    title: 'SEO + AEO Audit',
    description: 'Automatically discover public website pages and review SEO and answer-oriented content structure.',
    category: 'Website & SEO',
    hub: 'free',
    kind: 'site_heuristic',
    icon: 'globe',
    featured: true,
    methodologyVersion: '1.0.0',
    fields: [
      txt('url', 'Public website URL', 'https://example.com', { type: 'url' }),
      txt('phrase', 'Target phrase (optional)', ''),
      txt('locale', 'Market / locale (context only)', 'India'),
    ],
  },
  {
    id: 'crm_score',
    title: 'CRM Maturity Score',
    description: 'Assess the practices behind a healthier sales pipeline.',
    category: 'CRM & Sales',
    hub: 'free',
    kind: 'self_reported_estimate',
    icon: 'users',
    methodologyVersion: '1.0.0',
    fields: [
      txt('crmProvider', 'CRM provider', ''),
      num('leads', 'Monthly leads', 100),
      num('teamSize', 'Sales team size', 1, { min: 1, max: 100000, step: 1 }),
      scale('assignment', 'Lead assignment', 'assignment'),
      scale('followup', 'Follow-up discipline', 'followup'),
      scale('pipeline', 'Pipeline stages and stage ageing', 'pipeline'),
      scale('completeness', 'Data completeness', 'completeness'),
      scale('automation', 'Automation rules', 'automation'),
      scale('reporting', 'Reporting and improvement', 'reporting'),
    ],
  },
  {
    id: 'roi_calculator',
    title: 'Business ROI Calculator',
    description: 'Compare contribution, costs and cash flow across three editable scenarios.',
    category: 'Financial Planning',
    hub: 'free',
    kind: 'financial_scenario',
    icon: 'calculator',
    methodologyVersion: '1.0.0',
    fields: [
      ...ROI_BASE_FIELDS,
      pct('leadChange', 'Scenario lead change (%)', 0, { min: -100, max: 1000 }),
      num('pessimisticChange', 'Pessimistic change to scenario conversion (percentage points)', -1, { min: -100, max: 0 }),
      num('optimisticChange', 'Optimistic change to scenario conversion (percentage points)', 1, { min: 0, max: 100 }),
    ],
  },
  {
    id: 'whatsapp_roi',
    title: 'WhatsApp Automation ROI',
    description: 'Model messaging costs and contribution using your own conversion assumptions.',
    category: 'Marketing Growth',
    hub: 'both',
    kind: 'financial_scenario',
    icon: 'message',
    methodologyVersion: '1.0.0',
    fields: WHATSAPP_FIELDS,
  },
  {
    id: 'ai_agent_cost',
    title: 'AI Agent Cost Calculator',
    description: 'Compare manual and hybrid task costs over one, three and five years.',
    category: 'AI & Automation',
    hub: 'free',
    kind: 'financial_scenario',
    icon: 'bot',
    methodologyVersion: '1.0.0',
    fields: [
      num('tasks', 'Tasks per cycle', 100),
      num('cycles', 'Cycles per month', 20),
      num('minutes', 'Manual minutes per task', 5, { max: 10080 }),
      num('hourlyCost', 'Loaded labour cost / hour', 500),
      pct('success', 'Automation success (%)', 80),
      num('reviewMinutes', 'Review minutes per automated task', 1),
      num('modelCost', 'Model usage cost per attempted task', 0.5),
      num('softwareCost', 'Monthly licences', 2000),
      num('infrastructureCost', 'Monthly infrastructure', 1000),
      num('maintenanceCost', 'Monthly maintenance', 1000),
      num('setupCost', 'One-time setup cost', 15000),
    ],
  },
  {
    id: 'lead_value',
    title: 'Lead Value Calculator',
    description: 'Find contribution per lead and acquisition break-even without invented LTV multipliers.',
    category: 'CRM & Sales',
    hub: 'free',
    kind: 'financial_scenario',
    icon: 'target',
    methodologyVersion: '1.0.0',
    fields: [
      num('leads', 'Leads', 500),
      pct('conversion', 'Conversion (%)', 5),
      num('saleValue', 'Average order value', 2000),
      pct('margin', 'Gross margin (%)', 40),
      pct('refund', 'Refund rate (%)', 0),
      num('acquisitionCost', 'Acquisition spend', 5000),
      num('repeatOrders', 'Expected additional orders per retained customer', 0, { max: 100 }),
      pct('retention', 'Retention probability (%)', 0),
    ],
  },
  {
    id: 'marketing_budget',
    title: 'Marketing Budget Calculator',
    description: 'Allocate your budget and forecast only where you have historical channel data.',
    category: 'Marketing Growth',
    hub: 'free',
    kind: 'financial_scenario',
    icon: 'chart',
    methodologyVersion: '1.0.0',
    fields: [
      num('revenue', 'Monthly revenue', 100000),
      num('budget', 'Monthly marketing budget', 10000),
      num('budgetCap', 'Maximum monthly spend', 10000),
      txt('objective', 'Business objective', 'Generate qualified enquiries'),
      num('desiredLeads', 'Desired monthly leads', 0),
      {
        key: 'channels',
        label: 'Channel allocation and historical data',
        type: 'channels',
        default: [
          { name: 'SEO', weight: 25, cpl: null, conversion: null, contribution: null },
          { name: 'Paid Search', weight: 25, cpl: null, conversion: null, contribution: null },
          { name: 'Social Media', weight: 20, cpl: null, conversion: null, contribution: null },
          { name: 'Email', weight: 10, cpl: null, conversion: null, contribution: null },
          { name: 'CRM/Automation', weight: 10, cpl: null, conversion: null, contribution: null },
          { name: 'Other', weight: 10, cpl: null, conversion: null, contribution: null },
        ],
      },
    ],
  },
  {
    id: 'revenue_growth',
    title: 'Revenue Growth',
    description: 'Compare deal contribution at current and target close rates.',
    category: 'Financial Planning',
    hub: 'roi',
    kind: 'financial_scenario',
    icon: 'chart',
    methodologyVersion: '1.0.0',
    fields: [
      ...ROI_BASE_FIELDS.filter((f) => !['laborSavings', 'operatingCosts'].includes(f.key)),
      num('acquisitionCost', 'Additional monthly acquisition cost', 5000),
    ],
  },
  {
    id: 'marketing_roi',
    title: 'Marketing ROI',
    description: 'Separate return on ad spend from margin-based marketing return.',
    category: 'Marketing Growth',
    hub: 'roi',
    kind: 'financial_scenario',
    icon: 'chart',
    methodologyVersion: '1.0.0',
    fields: [
      num('spend', 'Campaign spend', 10000),
      num('leads', 'Attributable leads', 200),
      num('sales', 'Attributed sales', 10),
      num('saleValue', 'Average sale value', 2000),
      pct('margin', 'Gross margin (%)', 40),
    ],
  },
  {
    id: 'automation_savings',
    title: 'Automation Savings',
    description: 'Estimate recovered task hours after human review and operating costs.',
    category: 'AI & Automation',
    hub: 'roi',
    kind: 'financial_scenario',
    icon: 'bot',
    methodologyVersion: '1.0.0',
    fields: [...AUTOMATION_BASE_FIELDS, pct('repetitive', 'Share of time in repetitive work (%)', 70)],
  },
  {
    id: 'ai_employee_savings',
    title: 'AI Employee Savings',
    description: 'Compare eligible task labour with a reviewed AI-assisted workflow.',
    category: 'AI & Automation',
    hub: 'roi',
    kind: 'financial_scenario',
    icon: 'bot',
    methodologyVersion: '1.0.0',
    fields: AUTOMATION_BASE_FIELDS,
  },
  {
    id: 'ai_calling_roi',
    title: 'AI Calling ROI',
    description: 'Model calling outcomes and costs without claiming calls have occurred.',
    category: 'CRM & Sales',
    hub: 'roi',
    kind: 'financial_scenario',
    icon: 'message',
    methodologyVersion: '1.0.0',
    fields: [
      num('calls', 'Calls per month', 1000),
      pct('contact', 'Contact rate (%)', 40),
      pct('booking', 'Booking rate among contacts (%)', 10),
      pct('showup', 'Appointment show-up (%)', 70),
      pct('close', 'Sales close rate among attended appointments (%)', 20),
      num('contribution', 'Contribution per sale', 5000),
      num('manualCost', 'Manual cost per call', 20),
      num('telephonyCost', 'Telephony cost per call', 2),
      num('aiCost', 'AI cost per call', 5),
      num('oversightCost', 'Monthly human oversight', 1000),
      num('setupCost', 'One-time setup', 5000),
    ],
  },
  {
    id: 'sales_productivity',
    title: 'Sales Rep Productivity',
    description: 'Value recovered selling time using your activity and opportunity assumptions.',
    category: 'CRM & Sales',
    hub: 'roi',
    kind: 'financial_scenario',
    icon: 'users',
    methodologyVersion: '1.0.0',
    fields: [
      num('reps', 'Sales representatives', 5, { max: 100000, step: 1 }),
      num('adminHours', 'Admin hours per representative / week', 10, { max: 168 }),
      pct('reduction', 'Admin time reduction (%)', 30),
      pct('redeployed', 'Recovered time spent selling (%)', 50),
      num('hourlyCost', 'Loaded labour cost / hour', 500),
      num('activities', 'Activities per selling hour', 5),
      pct('qualified', 'Activities producing qualified opportunities (%)', 10),
      pct('close', 'Opportunity conversion (%)', 20),
      num('saleValue', 'Average sale value', 10000),
      pct('margin', 'Gross margin (%)', 40),
      num('softwareCost', 'Monthly tools and operating costs', 2000),
      num('setupCost', 'One-time setup', 5000),
    ],
  },
  {
    id: 'support_savings',
    title: 'Customer Support Savings',
    description: 'Model ticket containment, escalations and quality review costs.',
    category: 'AI & Automation',
    hub: 'roi',
    kind: 'financial_scenario',
    icon: 'message',
    methodologyVersion: '1.0.0',
    fields: [
      num('tickets', 'Tickets per month', 1000),
      num('minutes', 'Manual minutes per ticket', 10),
      num('hourlyCost', 'Loaded support cost / hour', 500),
      pct('coverage', 'Automation coverage (%)', 60),
      pct('resolution', 'Resolution rate of covered tickets (%)', 70),
      pct('escalation', 'Escalation rate of resolved tickets (%)', 10),
      num('reviewMinutes', 'Review minutes per covered ticket', 1),
      num('softwareCost', 'Monthly platform and model costs', 3000),
      num('setupCost', 'One-time setup', 5000),
    ],
  },
];

export const TOOL_MAP = Object.fromEntries(DEFAULT_TOOLS.map((t) => [t.id, t]));

export function getDefaultInputs(toolId: string): Record<string, unknown> {
  const def = TOOL_MAP[toolId];
  if (!def) return {};
  return Object.fromEntries(def.fields.map((f) => [f.key, structuredClone(f.default)]));
}

export function seedGrowthTools(): void {
  const ts = nowIso();
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO growth_tools
     (id, title, description, category, hub, kind, provider, featured, enabled, visible, display_order, methodology_version, fields_json, config_json, revision, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, 1, ?)`,
  );
  const methodStmt = db.prepare(
    `INSERT OR IGNORE INTO growth_tool_methods (id, tool_id, version, summary, config_json, changed_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );

  DEFAULT_TOOLS.forEach((t, idx) => {
    const config = {
      icon: t.icon || 'calculator',
      intro: t.description,
      defaults: { ...getDefaultInputs(t.id), currency: 'INR' },
      currencies: SUPPORTED_CURRENCIES,
      helperText:
        'Illustrative defaults: replace these values with your own business assumptions. Monthly values unless the field says otherwise.',
      reportBrand: 'Natton Digital',
      ...(t.id === 'ai_readiness'
        ? { weights: { Data: 20, Process: 20, Skills: 20, Governance: 20, 'Use Cases': 20 } }
        : {}),
    };
    const info = stmt.run(
      t.id,
      t.title,
      t.description,
      t.category,
      t.hub,
      t.kind,
      t.provider || null,
      t.featured ? 1 : 0,
      idx + 1,
      t.methodologyVersion,
      JSON.stringify(t.fields),
      JSON.stringify(config),
      ts,
    );
    if (info.changes > 0) {
      methodStmt.run(
        newId(),
        t.id,
        t.methodologyVersion,
        'Initial verified methodology definition',
        JSON.stringify(config),
        'system',
        ts,
      );
    }
  });

  // Ensure existing ai_readiness seed uses the canonical equal 20% domain weights
  const aiRow = db.prepare(`SELECT config_json, revision FROM growth_tools WHERE id = 'ai_readiness'`).get() as
    | { config_json: string; revision: number }
    | undefined;
  if (aiRow && aiRow.revision === 1) {
    try {
      const cfg = JSON.parse(aiRow.config_json || '{}');
      if (cfg.weights && cfg.weights.Data === 25) {
        cfg.weights = { Data: 20, Process: 20, Skills: 20, Governance: 20, 'Use Cases': 20 };
        db.prepare(`UPDATE growth_tools SET config_json = ? WHERE id = 'ai_readiness'`).run(JSON.stringify(cfg));
      }
    } catch {
      // ignore malformed json
    }
  }
}

export function listGrowthTools(includeHidden = false) {
  const rows = db
    .prepare(
      `SELECT t.*, (SELECT COUNT(*) FROM growth_submissions s WHERE s.tool_id = t.id) as total_usage
       FROM growth_tools t
       ${includeHidden ? '' : 'WHERE t.enabled = 1 AND t.visible = 1'}
       ORDER BY t.display_order ASC, t.title ASC`,
    )
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => {
    const def = TOOL_MAP[String(r.id)];
    const kind = String(r.kind);
    const hasPsKey = Boolean((process.env.PAGESPEED_API_KEY || '').trim());
    const availability =
      kind === 'financial_scenario'
        ? { state: 'available', message: 'Deterministic scenario calculator' }
        : kind === 'self_reported_estimate'
          ? { state: 'available', message: 'Self-reported assessment' }
          : r.id === 'seo_aeo_audit'
            ? { state: 'available', publicAnalysis: true, message: 'Full-site live technical inspection' }
            : {
                state: hasPsKey ? 'configured' : 'available',
                publicAnalysis: true,
                message: hasPsKey
                  ? 'Google PageSpeed Insights v5 configured; live Lighthouse results returned directly from Google PSI'
                  : 'Google PageSpeed Insights v5 active (configure PAGESPEED_API_KEY for dedicated API quota)',
              };
    return {
      id: r.id,
      title: r.title,
      description: r.description,
      category: r.category,
      hub: r.hub,
      kind: r.kind,
      provider: r.provider,
      featured: Boolean(r.featured),
      enabled: Boolean(r.enabled),
      visible: Boolean(r.visible),
      display_order: r.display_order,
      methodology_version: r.methodology_version,
      methodologyVersion: r.methodology_version,
      revision: r.revision,
      updated_at: r.updated_at,
      total_usage: Number(r.total_usage || 0),
      fields: def?.fields || JSON.parse(String(r.fields_json || '[]')),
      config: JSON.parse(String(r.config_json || '{}')),
      availability,
    };
  });
}

// --- Deterministic calculation helpers (exact parity with site engine) ---
const zFrac = (v: unknown) => Number(v || 0) / 100;
const nval = (v: unknown, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

function makeMetric(label: string, value: number | null, unit = 'currency', annualValue?: number) {
  return {
    label,
    value: value === null || !Number.isFinite(value) ? null : Number(value),
    unit,
    ...(annualValue !== undefined
      ? { annualValue: Number.isFinite(annualValue) ? Number(annualValue) : null }
      : {}),
  };
}

function summarizeInvestment(monthlyBenefit: number, monthlyCost: number, setupCost: number) {
  const monthlyNet = monthlyBenefit - monthlyCost;
  const investment = setupCost + monthlyCost * 12;
  const net = monthlyNet * 12 - setupCost;
  const roi = investment > 0 ? (net / investment) * 100 : null;
  const payback = setupCost === 0 ? 0 : monthlyNet > 0 ? setupCost / monthlyNet : null;
  const cashFlow = Array.from({ length: 12 }, (_, idx) => ({
    month: idx + 1,
    net: monthlyNet - (idx === 0 ? setupCost : 0),
    cumulative: monthlyNet * (idx + 1) - setupCost,
  }));
  return {
    monthlyBenefit,
    monthlyCost,
    setupCost,
    monthlyNet,
    investment,
    net,
    roi,
    payback,
    cashFlow,
  };
}

function investmentMetrics(e: ReturnType<typeof summarizeInvestment>) {
  return [
    makeMetric('Monthly benefit before new costs', e.monthlyBenefit, 'currency', e.monthlyBenefit * 12),
    makeMetric('Monthly recurring costs', e.monthlyCost, 'currency', e.monthlyCost * 12),
    makeMetric('One-time setup cost', e.setupCost, 'currency'),
    makeMetric('Monthly net benefit', e.monthlyNet, 'currency', e.monthlyNet * 12),
    makeMetric('First-year net benefit after setup', e.net, 'currency'),
    makeMetric('First-year ROI on additional investment', e.roi, 'percent'),
    makeMetric('Simple payback', e.payback, 'months'),
  ];
}

function computeRoiScenario(s: Record<string, unknown>, targetConv: number) {
  if (targetConv < 0 || targetConv > 100) {
    throw new Error('Scenario conversion rates must be between 0% and 100%.');
  }
  const leads = nval(s.leads);
  const scenarioLeads = leads * (1 + zFrac(s.leadChange || 0));
  const baseline = leads * zFrac(s.conversion) * nval(s.saleValue) * zFrac(s.margin);
  const scenario = scenarioLeads * zFrac(targetConv) * nval(s.saleValue) * zFrac(s.margin);
  return {
    baseline,
    scenario,
    incremental: scenario - baseline,
    summary: summarizeInvestment(scenario - baseline + nval(s.laborSavings), nval(s.operatingCosts), nval(s.setupCost)),
  };
}

export function runDeterministicTool(
  toolId: string,
  rawInputs: Record<string, unknown>,
  config: Record<string, unknown> = {},
) {
  const def = TOOL_MAP[toolId];
  if (!def) throw new Error('Unknown tool.');

  const defaults = getDefaultInputs(toolId);
  const s: Record<string, unknown> = { ...defaults, ...rawInputs };
  const currency = SUPPORTED_CURRENCIES.includes(String(s.currency || 'INR'))
    ? String(s.currency || 'INR')
    : 'INR';

  const result: Record<string, unknown> = {
    toolId,
    method: def.kind,
    methodologyVersion: def.methodologyVersion,
    currency,
    period:
      def.kind === 'self_reported_estimate'
        ? 'point-in-time assessment'
        : 'monthly inputs; first-year returns include setup',
    inputs: { ...s, currency },
    metrics: [] as ReturnType<typeof makeMetric>[],
    assumptions:
      def.kind === 'self_reported_estimate'
        ? ['Scores use the answers supplied by the respondent.']
        : [
            'Values are user-entered scenario assumptions, not observed business results.',
            'No guaranteed conversion improvement, revenue or cost savings.',
            'No tax, financing, discounting, or currency conversion is applied.',
          ],
    methodology: [] as string[],
    warnings: [] as string[],
    recommendations: [] as string[],
    dataSources: [def.kind === 'self_reported_estimate' ? 'Respondent answers' : 'User-entered inputs'],
  };

  if (toolId === 'ai_readiness') {
    const weights: Record<string, number> = (config.weights as Record<string, number>) || {
      Data: 20,
      Process: 20,
      Skills: 20,
      Governance: 20,
      'Use Cases': 20,
    };
    if (AI_READINESS_QUESTIONS.some((q) => String(s[q.key] ?? 'unanswered') === 'unanswered')) {
      throw new Error('Answer each readiness question or choose Not applicable.');
    }
    for (const q of AI_READINESS_QUESTIONS) {
      const val = String(s[q.key]);
      if (val !== 'na') {
        const scoreNum = Number(val);
        if (!Number.isFinite(scoreNum) || scoreNum < 0 || scoreNum > 4) {
          throw new Error(`Invalid answer for ${q.label}.`);
        }
      }
    }

    const domains = Object.keys(weights).map((domain) => {
      const answers = AI_READINESS_QUESTIONS.filter((q) => q.domain === domain).map((q) => ({
        question: q.label,
        key: q.key,
        answer: String(s[q.key]),
      }));
      const scored = answers.filter((a) => a.answer !== 'na');
      const score = scored.length
        ? (scored.reduce((acc, a) => acc + Number(a.answer), 0) / (4 * scored.length)) * 100
        : null;
      return { domain, weight: Number(weights[domain] || 20), score, answers };
    });

    const applicable = domains.filter((d) => d.score !== null);
    const scoredAnswers = domains.flatMap((d) => d.answers).filter((a) => a.answer !== 'na').length;
    if (scoredAnswers < 5 || applicable.length < 3) {
      throw new Error('At least five scored answers across three domains are required for a meaningful estimate.');
    }

    const weightSum = applicable.reduce((acc, d) => acc + d.weight, 0) || 1;
    const overall = applicable.reduce((acc, d) => acc + (d.score || 0) * d.weight, 0) / weightSum;
    const sortedDomains = [...applicable].sort((a, b) => (a.score || 0) - (b.score || 0)).map((d) => d.domain);
    const domainAdvice: Record<string, string> = {
      Data: 'Check data quality and permissions before choosing a pilot.',
      Process: 'Document a repeatable task, its owner, and a baseline.',
      Skills: 'Give the pilot team practical training and review time.',
      Governance: 'Define privacy, access controls, approval, and incident ownership.',
      'Use Cases': 'Choose a measurable use case and track cost, quality, and time.',
    };
    const staff = Math.max(1, nval(s.staff, 1));
    const quickWins = sortedDomains.slice(0, 3).map((d) => domainAdvice[d] || `Strengthen ${d.toLowerCase()} practices.`);
    const plan = [
      { days: 30, action: domainAdvice[sortedDomains[0]] || 'Strengthen your highest-priority foundation.' },
      { days: 60, action: 'Run one small pilot with human review and compare it with the baseline.' },
      { days: 90, action: 'Review measured quality, cost and risk before extending the pilot.' },
    ];
    const rollout =
      staff <= 10
        ? 'Start with one owner and one repeatable workflow.'
        : staff <= 50
          ? 'Start with a small cross-functional pilot team.'
          : 'Use a staged rollout with accountable departmental owners.';

    result.readiness = {
      overall,
      domains,
      completeness: 100,
      scoredAnswers,
      excludedAnswers: 10 - scoredAnswers,
      weights,
      quickWins,
      plan,
      rollout,
    };
    result.metrics = [
      makeMetric('Estimated AI readiness', overall, 'score'),
      ...domains.map((d) => makeMetric(d.domain, d.score, 'score')),
    ];
    result.methodology = [
      'Self-reported maturity: each scored answer is 0–4; domain score = sum / (4 × answered applicable questions) × 100.',
      'Overall = weighted mean of applicable domains. N/A is excluded; unanswered questions block completion. Weights are Natton configuration, not independent benchmarks.',
    ];
    result.recommendations = [...quickWins, rollout];
    result.warnings = ['A self-reported estimate, not an independently audited certification.'];
    return result;
  }

  if (toolId === 'crm_score') {
    const qFields = def.fields.filter((f) => f.domain);
    if (qFields.some((f) => String(s[f.key] ?? 'unanswered') === 'unanswered')) {
      throw new Error('Answer each CRM practice question or choose Not applicable.');
    }
    const applicable = qFields.filter((f) => String(s[f.key]) !== 'na');
    if (applicable.length < 3) {
      throw new Error('At least three scored CRM practices are required.');
    }
    const overall = (applicable.reduce((acc, f) => acc + Number(s[f.key]), 0) / (applicable.length * 4)) * 100;
    const leads = nval(s.leads, 100);
    const teamSize = Math.max(1, nval(s.teamSize, 1));

    result.metrics = [
      makeMetric('Estimated CRM maturity', overall, 'score'),
      ...applicable.map((f) => makeMetric(f.label, (Number(s[f.key]) / 4) * 100, 'score')),
    ];
    result.methodology = [
      'Equal weighting across applicable practices; 0 = not in place, 4 = measured and improved; score = mean(answer / 4) × 100.',
      'Team size and lead volume guide rollout priorities; selecting a CRM does not connect an account.',
    ];
    result.recommendations = [
      ...applicable.filter((f) => Number(s[f.key]) < 3).map((f) => `Prioritise ${f.label.toLowerCase()}.`),
      `Plan ownership for approximately ${(leads / teamSize).toFixed(1)} new leads per team member per month.`,
    ];
    result.warnings = ['Self-reported practice estimate; no CRM account data was accessed.'];
    return result;
  }

  if (toolId === 'roi_calculator') {
    const targetConv = nval(s.targetConversion);
    const base = computeRoiScenario(s, targetConv);
    const scenariosDef: Array<[string, number]> = [
      ['Pessimistic', targetConv + nval(s.pessimisticChange, -1)],
      ['Base', targetConv],
      ['Optimistic', targetConv + nval(s.optimisticChange, 1)],
    ];
    result.scenarios = scenariosDef.map(([label, conv]) => {
      const p = computeRoiScenario(s, Math.max(0, Math.min(100, conv)));
      return {
        label,
        conversion: Math.max(0, Math.min(100, conv)),
        contribution: p.scenario,
        monthlyNet: p.summary.monthlyNet,
        firstYearNet: p.summary.net,
        roi: p.summary.roi,
      };
    });
    result.metrics = [
      makeMetric('Baseline monthly contribution', base.baseline, 'currency', base.baseline * 12),
      makeMetric('Scenario monthly contribution', base.scenario, 'currency', base.scenario * 12),
      ...investmentMetrics(base.summary),
    ];
    result.cashFlow = base.summary.cashFlow;
    result.methodology = [
      'Contribution = leads × conversion × average sale value × gross margin.',
      'Incremental contribution = scenario contribution − baseline contribution. Add entered labour savings, subtract entered incremental operating and setup costs.',
      'First-year ROI = (12 × incremental monthly net benefit − setup cost) / (setup cost + 12 × incremental operating cost) × 100.',
      'Payback = setup cost / positive monthly net benefit; no payback is reported for a non-positive net benefit.',
    ];
  } else if (toolId === 'whatsapp_roi') {
    const baseC = nval(s.leads) * zFrac(s.conversion) * nval(s.saleValue) * zFrac(s.margin);
    const scenC = nval(s.leads) * zFrac(s.targetConversion) * nval(s.saleValue) * zFrac(s.margin);
    const msgCost = nval(s.messages) * nval(s.messageCost);
    const recCost = msgCost + nval(s.platformCost) + nval(s.oversightCost);
    const summary = summarizeInvestment(scenC - baseC, recCost, nval(s.setupCost));
    const unitContrib = nval(s.saleValue) * zFrac(s.margin);

    result.metrics = [
      makeMetric('Baseline monthly contribution', baseC, 'currency', baseC * 12),
      makeMetric('Scenario monthly contribution', scenC, 'currency', scenC * 12),
      makeMetric('Monthly message cost', msgCost, 'currency', msgCost * 12),
      makeMetric('Additional sales needed to cover recurring costs', unitContrib > 0 ? recCost / unitContrib : null, 'number'),
      ...investmentMetrics(summary),
    ];
    result.cashFlow = summary.cashFlow;
    result.methodology = [
      'Additional contribution = leads × (scenario conversion − baseline conversion) × order value × margin.',
      'Recurring cost = messages × entered provider cost per message + platform fee + human oversight.',
      'ROI and payback use incremental contribution and entered costs, including first-year setup.',
    ];
    (result.warnings as string[]).push(
      'This model does not send messages or connect a WhatsApp account. Provider fees are your assumptions.',
    );
  } else if (toolId === 'ai_agent_cost') {
    const vol = nval(s.tasks) * nval(s.cycles);
    const manual = ((vol * nval(s.minutes)) / 60) * nval(s.hourlyCost);
    const succ = zFrac(s.success);
    const hybrid =
      ((vol * (1 - succ) * nval(s.minutes)) / 60) * nval(s.hourlyCost) +
      ((vol * succ * nval(s.reviewMinutes)) / 60) * nval(s.hourlyCost) +
      vol * nval(s.modelCost) +
      nval(s.softwareCost) +
      nval(s.infrastructureCost) +
      nval(s.maintenanceCost);
    const setup = nval(s.setupCost);
    const summary = summarizeInvestment(manual, hybrid, setup);

    result.metrics = [
      makeMetric('Monthly task volume', vol, 'number'),
      makeMetric('Manual monthly cost', manual, 'currency', manual * 12),
      makeMetric('Hybrid monthly cost', hybrid, 'currency', hybrid * 12),
      ...investmentMetrics(summary),
    ];
    result.comparison = [1, 3, 5].map((years) => ({
      years,
      manual: manual * 12 * years,
      hybrid: hybrid * 12 * years + setup,
      netSavings: (manual - hybrid) * 12 * years - setup,
    }));
    result.cashFlow = summary.cashFlow;
    result.methodology = [
      'Tasks = tasks per cycle × cycles per month. Manual cost = task volume × manual minutes / 60 × hourly cost.',
      'Hybrid labour = unsuccessful tasks × manual effort + successfully automated tasks × review effort.',
      'Hybrid cost adds model cost for every attempted task, licences, infrastructure and maintenance. Setup is counted once.',
    ];
  } else if (toolId === 'lead_value') {
    const leads = nval(s.leads);
    const conv = zFrac(s.conversion);
    const sales = leads * conv;
    const contribPerSale = nval(s.saleValue) * zFrac(s.margin) * (1 - zFrac(s.refund));
    const cplBreakeven = conv * contribPerSale;
    const actualCpl = leads > 0 ? nval(s.acquisitionCost) / leads : null;

    const metrics = [
      makeMetric('Expected sales', sales, 'number'),
      makeMetric('Contribution per first sale after refunds', contribPerSale, 'currency'),
      makeMetric('Expected contribution per lead / break-even CPL', cplBreakeven, 'currency'),
      makeMetric('Actual entered acquisition cost per lead', actualCpl, 'currency'),
      makeMetric('Contribution less acquisition spend', sales * contribPerSale - nval(s.acquisitionCost), 'currency'),
    ];
    if (nval(s.repeatOrders) > 0 && nval(s.retention) > 0) {
      metrics.push(
        makeMetric(
          'Modelled customer lifetime contribution',
          contribPerSale * (1 + nval(s.repeatOrders) * zFrac(s.retention)),
          'currency',
        ),
      );
    } else {
      (result.warnings as string[]).push('Lifetime contribution is not reported without repeat-order and retention assumptions.');
    }
    result.metrics = metrics;
    result.methodology = [
      'Expected sales = leads × conversion. Contribution per first sale = order value × margin × (1 − refund rate).',
      'Contribution per lead = conversion × contribution per first sale; this is the first-sale break-even acquisition cost per lead.',
      'When supplied, lifetime contribution = first-sale contribution × (1 + expected extra orders × retention probability).',
    ];
  } else if (toolId === 'marketing_budget') {
    const budget = nval(s.budget);
    const cap = nval(s.budgetCap, budget);
    if (budget > cap) throw new Error('The entered budget exceeds your spending cap.');

    const channels = Array.isArray(s.channels)
      ? (s.channels as Array<Record<string, unknown>>)
      : (getDefaultInputs('marketing_budget').channels as Array<Record<string, unknown>>);

    const names = channels.map((c) => String(c.name || '').trim().toLowerCase());
    if (new Set(names).size !== names.length) {
      throw new Error('Channel names must be unique.');
    }
    const totalWeight = channels.reduce((acc, c) => acc + nval(c.weight), 0);
    if (Math.abs(totalWeight - 100) > 0.01) {
      throw new Error('Channel allocations must add up to 100%.');
    }

    const budgetMinor = Math.round(budget * 100);
    let used = 0;
    const allocations = channels.map((ch, idx) => {
      const minor = idx === channels.length - 1 ? budgetMinor - used : Math.floor((budgetMinor * nval(ch.weight)) / 100);
      used += minor;
      const amount = minor / 100;
      const cpl = ch.cpl !== null && ch.cpl !== '' && Number(ch.cpl) > 0 ? Number(ch.cpl) : null;
      const conv = ch.conversion !== null && ch.conversion !== '' && Number.isFinite(Number(ch.conversion)) ? Number(ch.conversion) : null;
      const contrib =
        ch.contribution !== null && ch.contribution !== '' && Number.isFinite(Number(ch.contribution))
          ? Number(ch.contribution)
          : null;
      const expectedLeads = cpl ? amount / cpl : null;
      const expectedSales = expectedLeads !== null && conv !== null ? expectedLeads * (conv / 100) : null;
      const expectedContribution = expectedSales !== null && contrib !== null ? expectedSales * contrib : null;
      return {
        channel: String(ch.name || `Channel ${idx + 1}`),
        percentage: nval(ch.weight),
        amount,
        expectedLeads,
        expectedSales,
        expectedContribution,
      };
    });
    const allHaveLeads = allocations.every((a) => a.expectedLeads !== null);
    const totalLeads = allHaveLeads ? allocations.reduce((acc, a) => acc + (a.expectedLeads || 0), 0) : null;

    result.allocations = allocations;
    result.metrics = [
      makeMetric('Allocated monthly budget', budget, 'currency', budget * 12),
      makeMetric('Budget as share of monthly revenue', nval(s.revenue) > 0 ? (budget / nval(s.revenue)) * 100 : null, 'percent'),
      makeMetric('Expected leads from complete historical CPL data', totalLeads, 'number'),
    ];
    result.methodology = [
      'Percentages are user allocations and must total exactly 100%.',
      'Budget is allocated in minor currency units; rounding remainder is assigned to the final channel so amounts sum exactly to the budget.',
      'Expected leads = channel budget / historical CPL. Expected sales and contribution require that channel’s entered conversion and contribution data.',
    ];
    (result.warnings as string[]).push(
      'No recommended spend percentage or channel performance is assumed. Missing historical data produces no forecast.',
    );
    if (totalLeads !== null && nval(s.desiredLeads) > totalLeads) {
      (result.warnings as string[]).push('The desired lead target exceeds the forecast supported by your entered channel data.');
    }
  } else if (toolId === 'revenue_growth') {
    const baseDeals = nval(s.leads) * zFrac(s.conversion);
    const scenDeals = nval(s.leads) * zFrac(s.targetConversion);
    const baseC = baseDeals * nval(s.saleValue) * zFrac(s.margin);
    const scenC = scenDeals * nval(s.saleValue) * zFrac(s.margin);
    const summary = summarizeInvestment(scenC - baseC, nval(s.acquisitionCost), nval(s.setupCost));

    result.metrics = [
      makeMetric('Baseline expected deals', baseDeals, 'number'),
      makeMetric('Scenario expected deals', scenDeals, 'number'),
      makeMetric('Incremental deals', scenDeals - baseDeals, 'number'),
      makeMetric('Baseline contribution', baseC, 'currency', baseC * 12),
      makeMetric('Scenario contribution', scenC, 'currency', scenC * 12),
      ...investmentMetrics(summary),
    ];
    result.cashFlow = summary.cashFlow;
    result.methodology = [
      'Expected deals = monthly leads × close rate. Contribution = deals × sale value × margin.',
      'Entered acquisition cost is treated as additional monthly scenario spend; setup is counted once.',
    ];
  } else if (toolId === 'marketing_roi') {
    const leads = nval(s.leads);
    const sales = nval(s.sales);
    if (sales > leads) {
      throw new Error('Attributed sales cannot exceed attributable leads in this first-sale model.');
    }
    const spend = nval(s.spend);
    const rev = sales * nval(s.saleValue);
    const contrib = rev * zFrac(s.margin);

    result.metrics = [
      makeMetric('Attributable revenue', rev, 'currency', rev * 12),
      makeMetric('Attributable gross contribution', contrib, 'currency', contrib * 12),
      makeMetric('Contribution after campaign spend', contrib - spend, 'currency', (contrib - spend) * 12),
      makeMetric('Profit-based ROI', spend > 0 ? ((contrib - spend) / spend) * 100 : null, 'percent'),
      makeMetric('ROAS (revenue / spend)', spend > 0 ? rev / spend : null, 'ratio'),
      makeMetric('Cost per lead', leads > 0 ? spend / leads : null, 'currency'),
    ];
    result.methodology = [
      'Revenue = attributed sales × sale value. Gross contribution = revenue × gross margin.',
      'Profit-based ROI = (gross contribution − campaign spend) / campaign spend × 100. ROAS = revenue / campaign spend. They are different measures.',
    ];
  } else if (toolId === 'automation_savings' || toolId === 'ai_employee_savings') {
    const eligible =
      ((nval(s.employees) * nval(s.hoursPerWeek) * 52) / 12) *
      (toolId === 'automation_savings' ? zFrac(s.repetitive) : 1);
    const covered = eligible * zFrac(s.automation);
    const review = covered * zFrac(s.review);
    const recovered = covered - review;
    const savedValue = recovered * nval(s.hourlyCost);
    const opCost = nval(s.softwareCost) + nval(s.maintenanceCost);
    const setupCost = nval(s.setupCost);
    const summary = summarizeInvestment(savedValue, opCost, setupCost);

    result.metrics = [
      makeMetric('Eligible monthly task hours', eligible, 'hours', eligible * 12),
      makeMetric('Recovered monthly hours after review', recovered, 'hours', recovered * 12),
      makeMetric('Review hours', review, 'hours', review * 12),
      makeMetric('Baseline eligible labour cost', eligible * nval(s.hourlyCost), 'currency', eligible * nval(s.hourlyCost) * 12),
      makeMetric(
        'Scenario remaining labour and operating cost',
        (eligible - recovered) * nval(s.hourlyCost) + opCost,
        'currency',
        ((eligible - recovered) * nval(s.hourlyCost) + opCost) * 12,
      ),
      ...investmentMetrics(summary),
    ];
    result.cashFlow = summary.cashFlow;
    result.scenarios = [-10, 0, 10].map((delta) => {
      const cov = Math.max(0, Math.min(100, nval(s.automation) + delta));
      const rec = eligible * zFrac(cov) * (1 - zFrac(s.review));
      const mNet = rec * nval(s.hourlyCost) - opCost;
      const fyNet = mNet * 12 - setupCost;
      const inv = setupCost + opCost * 12;
      return {
        label: delta < 0 ? 'Lower coverage' : delta > 0 ? 'Higher coverage' : 'Base',
        coverage: cov,
        monthlyNet: mNet,
        firstYearNet: fyNet,
        roi: inv > 0 ? (fyNet / inv) * 100 : null,
      };
    });
    result.methodology = [
      'Weekly hours are annualised with 52 weeks and divided by 12 for monthly results.',
      'Saved hours = eligible hours × task coverage × (1 − human review share).',
      'Time value is a capacity estimate, not a guaranteed reduction in payroll. Operating cost and setup are included in net savings.',
    ];
  } else if (toolId === 'ai_calling_roi') {
    const calls = nval(s.calls);
    const connected = calls * zFrac(s.contact);
    const appointments = connected * zFrac(s.booking);
    const sales = appointments * zFrac(s.showup) * zFrac(s.close);
    const contrib = sales * nval(s.contribution);
    const manualMonthly = calls * nval(s.manualCost);
    const aiMonthly = calls * (nval(s.telephonyCost) + nval(s.aiCost)) + nval(s.oversightCost);
    const summary = summarizeInvestment(manualMonthly, aiMonthly, nval(s.setupCost));

    result.metrics = [
      makeMetric('Expected connected calls', connected, 'number'),
      makeMetric('Expected appointments', appointments, 'number'),
      makeMetric('Expected sales', sales, 'number'),
      makeMetric('Modelled sales contribution', contrib, 'currency', contrib * 12),
      makeMetric('Scenario contribution less calling cost', contrib - aiMonthly, 'currency', (contrib - aiMonthly) * 12),
      ...investmentMetrics(summary),
    ];
    result.cashFlow = summary.cashFlow;
    result.methodology = [
      'Expected sales = calls × contact rate × booking rate × show-up rate × close rate.',
      'Contribution is modelled; no actual call activity or incremental sales lift is claimed.',
      'Cost ROI compares the entered manual calling cost with AI telephony, AI usage, human oversight and setup, holding outcomes equal.',
    ];
  } else if (toolId === 'sales_productivity') {
    const recoveredHours = ((nval(s.reps) * nval(s.adminHours) * 52) / 12) * zFrac(s.reduction);
    const sellingHours = recoveredHours * zFrac(s.redeployed);
    const qualifiedOpps = sellingHours * nval(s.activities) * zFrac(s.qualified);
    const sales = qualifiedOpps * zFrac(s.close);
    const contrib = sales * nval(s.saleValue) * zFrac(s.margin);
    const remainingLabourValue = (recoveredHours - sellingHours) * nval(s.hourlyCost);
    const summary = summarizeInvestment(contrib + remainingLabourValue, nval(s.softwareCost), nval(s.setupCost));

    result.metrics = [
      makeMetric('Recovered monthly hours', recoveredHours, 'hours', recoveredHours * 12),
      makeMetric('Recovered hours assigned to selling', sellingHours, 'hours', sellingHours * 12),
      makeMetric('Expected qualified opportunities', qualifiedOpps, 'number'),
      makeMetric('Expected incremental sales', sales, 'number'),
      makeMetric('Expected additional contribution', contrib, 'currency', contrib * 12),
      ...investmentMetrics(summary),
    ];
    result.cashFlow = summary.cashFlow;
    result.methodology = [
      'Recovered hours = reps × weekly admin hours × 52 / 12 × reduction.',
      'Selling time × activities/hour × qualification rate × close rate = expected incremental sales.',
      'The same hour is not valued twice: redeployed selling hours contribute sales value; only the remaining hours receive labour capacity value.',
    ];
  } else if (toolId === 'support_savings') {
    const tickets = nval(s.tickets);
    const baselineHours = (tickets * nval(s.minutes)) / 60;
    const covered = tickets * zFrac(s.coverage);
    const contained = covered * zFrac(s.resolution) * (1 - zFrac(s.escalation));
    const reviewHours = (covered * nval(s.reviewMinutes)) / 60;
    const netRecoveredHours = (contained * nval(s.minutes)) / 60 - reviewHours;
    const softwareCost = nval(s.softwareCost);
    const setupCost = nval(s.setupCost);
    const summary = summarizeInvestment(netRecoveredHours * nval(s.hourlyCost), softwareCost, setupCost);

    result.metrics = [
      makeMetric('Baseline monthly support hours', baselineHours, 'hours', baselineHours * 12),
      makeMetric('Expected contained tickets after escalations', contained, 'number'),
      makeMetric('Net hours recovered after review', netRecoveredHours, 'hours', netRecoveredHours * 12),
      makeMetric(
        'Remaining labour and platform cost',
        (baselineHours - netRecoveredHours) * nval(s.hourlyCost) + softwareCost,
        'currency',
        ((baselineHours - netRecoveredHours) * nval(s.hourlyCost) + softwareCost) * 12,
      ),
      ...investmentMetrics(summary),
    ];
    result.cashFlow = summary.cashFlow;
    result.scenarios = [-10, 0, 10].map((delta) => {
      const resRate = Math.min(100, Math.max(0, nval(s.resolution) + delta));
      const recHrs = (covered * zFrac(resRate) * (1 - zFrac(s.escalation)) * nval(s.minutes)) / 60 - reviewHours;
      const mNet = recHrs * nval(s.hourlyCost) - softwareCost;
      const fyNet = mNet * 12 - setupCost;
      const inv = setupCost + softwareCost * 12;
      return {
        label: delta < 0 ? 'Lower resolution' : delta > 0 ? 'Higher resolution' : 'Base',
        resolution: resRate,
        monthlyNet: mNet,
        firstYearNet: fyNet,
        roi: inv > 0 ? (fyNet / inv) * 100 : null,
      };
    });
    result.methodology = [
      'Contained tickets = tickets × automation coverage × resolution rate × (1 − escalation rate).',
      'Saved hours = contained ticket handling hours − review hours for every covered ticket.',
      'Uncontained and escalated tickets retain full manual handling effort. No guaranteed quality improvement is assumed.',
    ];
  } else {
    throw new Error('This tool uses live public inspection rather than scenario calculation.');
  }

  // Standard recommendations & warnings parity
  const metrics = result.metrics as Array<{ label: string; value: number | null; unit: string }>;
  const recs = result.recommendations as string[];
  const warnings = result.warnings as string[];

  if (!recs.length) {
    const netMetric = metrics.find((m) => m.label === 'Monthly net benefit');
    recs.push(
      netMetric && netMetric.value !== null && netMetric.value < 0
        ? 'Review the cost and benefit assumptions: this scenario has negative monthly net benefit.'
        : 'Validate these assumptions with a small, measured pilot before committing the full budget.',
    );
    if (toolId === 'lead_value') {
      const actualCpl = metrics.find((m) => m.label === 'Actual entered acquisition cost per lead')?.value ?? null;
      const breakevenCpl =
        metrics.find((m) => m.label === 'Expected contribution per lead / break-even CPL')?.value ?? null;
      if (actualCpl !== null && breakevenCpl !== null && actualCpl > breakevenCpl) {
        recs.push(
          'Entered acquisition cost per lead exceeds expected first-sale contribution; review acquisition cost, conversion, and margin.',
        );
      }
    }
    if (toolId === 'marketing_budget') {
      recs.push('Replace missing channel history with measured CPL and conversion data before relying on forecasts.');
    }
  }

  if (metrics.some((m) => m.value === null)) {
    warnings.push('Some ratios or payback values are unavailable because their denominator is zero or no positive payback exists.');
  }
  if (metrics.some((m) => /net|saving/i.test(m.label) && m.value !== null && m.value < 0)) {
    warnings.push('Your scenario includes a net loss or negative savings. Review the entered assumptions.');
  }

  return result;
}

// --- SSRF-safe public URL validation & live HTML fetcher ---
function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    if (parts[0] >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) {
      return true;
    }
    if (lower.startsWith('::ffff:')) {
      return isPrivateIp(lower.slice(7));
    }
    return false;
  }
  return true;
}

export async function validatePublicUrl(rawUrl: string): Promise<URL> {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 2048 || /\s/.test(trimmed)) {
    throw new Error('Enter a valid public website URL.');
  }
  const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error('Enter a valid public website URL, such as example.com or https://example.com.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('Only public http:// and https:// URLs without credentials are supported.');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Private or internal addresses cannot be inspected.');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Private or internal IP addresses cannot be inspected.');
    return parsed;
  }
  try {
    const addrs = await dns.lookup(host, { all: true });
    if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
      throw new Error('This hostname resolves to a private or unreachable network address.');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('private')) throw err;
    throw new Error('Could not resolve that domain name. Check the spelling and try again.');
  }
  return parsed;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n < 65535 ? String.fromCharCode(n) : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '));
}

interface FetchedHttpPage {
  finalUrl: URL;
  status: number;
  ok: boolean;
  ttfbMs: number;
  totalMs: number;
  html: string;
  byteLength: number;
  headers: Record<string, string>;
  contentType: string;
  redirectCount: number;
}

async function fetchPublicPage(
  rawUrl: string,
  timeoutMs = 10000,
  validatedHosts?: Set<string>,
  maxBytes = 2 * 1024 * 1024,
): Promise<FetchedHttpPage> {
  const validateWithCache = async (u: string): Promise<URL> => {
    const trimmed = String(u || '').trim();
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    if (validatedHosts) {
      try {
        const parsed = new URL(normalized);
        if (['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password) {
          const host = parsed.hostname.toLowerCase();
          if (validatedHosts.has(host)) return parsed;
        }
      } catch {
        // fall through to full validator
      }
    }
    const valid = await validatePublicUrl(u);
    if (validatedHosts) validatedHosts.add(valid.hostname.toLowerCase());
    return valid;
  };

  let currentUrl = await validateWithCache(rawUrl);
  const start = Date.now();
  const deadline = start + timeoutMs;
  let response: Response | null = null;
  let redirectCount = 0;

  for (let hop = 0; hop < 5; hop++) {
    const remaining = Math.max(500, deadline - Date.now());
    const res = await fetch(currentUrl.href, {
      redirect: 'manual',
      signal: AbortSignal.timeout(remaining),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; NattonDigitalSiteInspector/1.0; +https://nattondigital.com)',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) {
        response = res;
        break;
      }
      const nextUrl = new URL(loc, currentUrl.href);
      currentUrl = await validateWithCache(nextUrl.href);
      redirectCount++;
      continue;
    }
    response = res;
    break;
  }

  if (!response) {
    throw new Error('Too many redirects while fetching that website.');
  }

  const ttfbMs = Date.now() - start;
  const contentType = response.headers.get('content-type') || '';
  const headers: Record<string, string> = {};
  response.headers.forEach((v, k) => {
    headers[k.toLowerCase()] = v;
  });

  // Cap body at maxBytes and enforce overall timeout across body streaming
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  if (reader) {
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        await reader.cancel().catch(() => {});
        break;
      }
      let timerId: ReturnType<typeof setTimeout> | undefined;
      const chunkResult = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((resolve) => {
          timerId = setTimeout(() => resolve({ done: true, value: undefined }), remaining);
        }),
      ]);
      if (timerId) clearTimeout(timerId);
      if (chunkResult.done) {
        if (Date.now() >= deadline) await reader.cancel().catch(() => {});
        break;
      }
      if (chunkResult.value) {
        totalBytes += chunkResult.value.byteLength;
        if (totalBytes <= maxBytes) {
          chunks.push(chunkResult.value);
        } else {
          await reader.cancel().catch(() => {});
          break;
        }
      }
    }
  }
  const buf = Buffer.concat(chunks);
  const html = buf.toString('utf8');
  const totalMs = Date.now() - start;

  return {
    finalUrl: currentUrl,
    status: response.status,
    ok: response.ok,
    ttfbMs,
    totalMs,
    html,
    byteLength: buf.byteLength,
    headers,
    contentType,
    redirectCount,
  };
}

function extractMetaContent(html: string, attrName: 'name' | 'property', value: string): string {
  const regex = new RegExp(
    `<meta[^>]+${attrName}=["']${value}["'][^>]*content=["']([^"']*)["']|<meta[^>]+content=["']([^"']*)["'][^>]*${attrName}=["']${value}["']`,
    'i',
  );
  const m = html.match(regex);
  return decodeHtmlEntities((m?.[1] || m?.[2] || '').trim());
}

interface ParsedPageEvidence {
  url: string;
  httpStatus: number;
  ok: boolean;
  ttfbMs: number;
  totalMs: number;
  byteLength: number;
  headers: Record<string, string>;
  redirectCount: number;
  title: string;
  description: string;
  canonical: string | null;
  robots: string;
  viewport: string;
  htmlLang: string;
  hasDoctype: boolean;
  hasCharset: boolean;
  ogTitle: string;
  h1: string[];
  h2: string[];
  h3Count: number;
  images: number;
  missingAlt: number;
  emptyAlt: number;
  imagesWithoutDimensions: number;
  lazyImages: number;
  schemaTypes: string[];
  malformedSchema: number;
  internalLinks: string[];
  uncrawlableLinks: number;
  unsafeBlankLinks: number;
  blockingScriptsInHead: number;
  stylesheetsInHead: number;
  totalScripts: number;
  mixedContentCount: number;
  hasNoindex: boolean;
  hasQuestionHeadings: boolean;
  ariaHiddenFocusableSuspect: boolean;
  emptyButtons: number;
  unlabeledInputs: number;
}

function parseHtmlEvidence(page: FetchedHttpPage): ParsedPageEvidence {
  const html = page.html;
  const origin = page.finalUrl.origin;

  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? stripTags(titleMatch[1]) : '';
  const description = extractMetaContent(html, 'name', 'description');
  const robotsMeta = extractMetaContent(html, 'name', 'robots');
  const xRobotsHeader = page.headers['x-robots-tag'] || '';
  const robots = [robotsMeta, xRobotsHeader].filter(Boolean).join(', ');
  const hasNoindex = /\bnoindex\b/i.test(robots);
  const viewport = extractMetaContent(html, 'name', 'viewport');
  const ogTitle = extractMetaContent(html, 'property', 'og:title');

  const canonicalMatch =
    html.match(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i) ||
    html.match(/<link[^>]+href=["']([^"']+)["'][^>]*rel=["']canonical["']/i);
  const canonical = canonicalMatch?.[1] ? decodeHtmlEntities(canonicalMatch[1].trim()) : null;

  const htmlTagMatch = html.match(/<html\b[^>]*>/i);
  const langMatch = htmlTagMatch?.[0].match(/\blang=["']([^"']+)["']/i);
  const htmlLang = langMatch ? langMatch[1].trim() : '';
  const hasDoctype = /^\s*<!doctype\s+html/i.test(html);
  const hasCharset = /<meta[^>]+charset=/i.test(html) || /charset=/i.test(page.contentType);

  const h1 = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)]
    .map((m) => stripTags(m[1]))
    .filter(Boolean);
  const h2 = [...html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)]
    .map((m) => stripTags(m[1]))
    .filter(Boolean);
  const h3Count = [...html.matchAll(/<h3\b[^>]*>/gi)].length;

  const hasQuestionHeadings = [...h1, ...h2].some(
    (h) => /\?$/.test(h) || /^(what|how|why|when|where|who|which|can|does|is|are|should)\b/i.test(h),
  );

  // Images inspection
  const imgTags = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  let missingAlt = 0;
  let emptyAlt = 0;
  let imagesWithoutDimensions = 0;
  let lazyImages = 0;
  for (const tag of imgTags) {
    const altMatch = tag.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!altMatch) {
      missingAlt++;
    } else {
      const val = (altMatch[1] ?? altMatch[2] ?? altMatch[3] ?? '').trim();
      if (val === '') emptyAlt++;
    }
    if (!/\bwidth\s*=/i.test(tag) || !/\bheight\s*=/i.test(tag)) {
      imagesWithoutDimensions++;
    }
    if (/\bloading\s*=\s*["']lazy["']/i.test(tag)) {
      lazyImages++;
    }
  }

  // JSON-LD structured data
  const ldJsonBlocks = [...html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  const schemaTypes = new Set<string>();
  let malformedSchema = 0;
  const collectTypes = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(collectTypes);
      return;
    }
    const rec = node as Record<string, unknown>;
    if (rec['@type']) {
      const types = Array.isArray(rec['@type']) ? rec['@type'] : [rec['@type']];
      types.forEach((t) => {
        if (typeof t === 'string' && t.trim()) schemaTypes.add(t.trim());
      });
    }
    if (Array.isArray(rec['@graph'])) {
      rec['@graph'].forEach(collectTypes);
    }
  };
  for (const b of ldJsonBlocks) {
    try {
      const parsedJson = JSON.parse(b[1]);
      collectTypes(parsedJson);
    } catch {
      malformedSchema++;
    }
  }

  // Links inspection
  const anchorTags = [...html.matchAll(/<a\b[^>]*>/gi)].map((m) => m[0]);
  const internalLinkSet = new Set<string>();
  let uncrawlableLinks = 0;
  let unsafeBlankLinks = 0;
  for (const tag of anchorTags) {
    const hrefMatch = tag.match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const href = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? '').trim();
    if (!href || href === '#' || /^javascript:/i.test(href)) {
      uncrawlableLinks++;
    } else if (!/^(mailto:|tel:|sms:|data:)/i.test(href)) {
      try {
        const resolved = new URL(href, page.finalUrl.href);
        if (resolved.origin === origin && ['http:', 'https:'].includes(resolved.protocol)) {
          resolved.hash = '';
          const cleanPath = resolved.href;
          if (!/\.(jpg|jpeg|png|gif|webp|svg|ico|pdf|zip|mp4|mp3|woff2?|ttf|css|js|xml|json)(\?|$)/i.test(resolved.pathname)) {
            internalLinkSet.add(cleanPath);
          }
        }
      } catch {
        // ignore invalid href
      }
    }
    if (/\btarget\s*=\s*["']_blank["']/i.test(tag) && !/\brel\s*=\s*["'][^"']*(noopener|noreferrer)/i.test(tag)) {
      unsafeBlankLinks++;
    }
  }

  // Head render-blocking resources
  const headMatch = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
  const headHtml = headMatch ? headMatch[1] : '';
  const headScripts = [...headHtml.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);
  const blockingScriptsInHead = headScripts.filter(
    (s) =>
      /\bsrc\s*=/i.test(s) &&
      !/\b(async|defer)\b/i.test(s) &&
      !/type\s*=\s*["'](module|application\/ld\+json)["']/i.test(s),
  ).length;
  const stylesheetsInHead = [...headHtml.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*>/gi)].length;
  const totalScripts = [...html.matchAll(/<script\b[^>]*\bsrc=/gi)].length;

  const mixedContentCount =
    page.finalUrl.protocol === 'https:'
      ? [...html.matchAll(/\b(?:src|href)\s*=\s*["']http:\/\/[^"']+\.(?:js|css|png|jpg|jpeg|webp|svg|woff2?)/gi)].length
      : 0;

  const ariaHiddenFocusableSuspect = /aria-hidden=["']true["'][^>]*>[\s\S]{0,400}<(?:a|button|input|select|textarea)\b/i.test(html);
  const emptyButtons = [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)].filter((m) => {
    const attrs = m[1] || '';
    const inner = stripTags(m[2] || '');
    return !inner && !/\baria-label\s*=/i.test(attrs) && !/\btitle\s*=/i.test(attrs);
  }).length;
  const unlabeledInputs = [...html.matchAll(/<input\b([^>]*)>/gi)].filter((m) => {
    const attrs = m[1] || '';
    if (/\btype\s*=\s*["'](?:hidden|submit|button|reset|image)["']/i.test(attrs)) return false;
    return !/\b(?:aria-label|aria-labelledby|title|placeholder|id)\s*=/i.test(attrs);
  }).length;

  return {
    url: page.finalUrl.href,
    httpStatus: page.status,
    ok: page.ok,
    ttfbMs: page.ttfbMs,
    totalMs: page.totalMs,
    byteLength: page.byteLength,
    headers: page.headers,
    redirectCount: page.redirectCount,
    title,
    description,
    canonical,
    robots,
    viewport,
    htmlLang,
    hasDoctype,
    hasCharset,
    ogTitle,
    h1,
    h2,
    h3Count,
    images: imgTags.length,
    missingAlt,
    emptyAlt,
    imagesWithoutDimensions,
    lazyImages,
    schemaTypes: [...schemaTypes],
    malformedSchema,
    internalLinks: [...internalLinkSet].slice(0, 300),
    uncrawlableLinks,
    unsafeBlankLinks,
    blockingScriptsInHead,
    stylesheetsInHead,
    totalScripts,
    mixedContentCount,
    hasNoindex,
    hasQuestionHeadings,
    ariaHiddenFocusableSuspect,
    emptyButtons,
    unlabeledInputs,
  };
}

function buildPageFindings(ev: ParsedPageEvidence) {
  const findings: Array<{
    severity: 'high' | 'medium' | 'low';
    issue: string;
    evidence: string;
    recommendation: string;
    url: string;
  }> = [];

  if (!ev.ok) {
    findings.push({
      severity: 'high',
      issue: 'Non-200 HTTP status',
      evidence: `Server returned HTTP ${ev.httpStatus}`,
      recommendation: 'Ensure public landing pages return HTTP 200 OK without server errors.',
      url: ev.url,
    });
  }
  if (new URL(ev.url).protocol !== 'https:') {
    findings.push({
      severity: 'high',
      issue: 'Not served over HTTPS',
      evidence: `Observed URL protocol is ${new URL(ev.url).protocol}`,
      recommendation: 'Serve the site over HTTPS and redirect HTTP traffic permanently.',
      url: ev.url,
    });
  }
  if (ev.hasNoindex) {
    findings.push({
      severity: 'high',
      issue: 'Noindex directive observed',
      evidence: `Robots directive: ${ev.robots}`,
      recommendation: 'Remove noindex from pages that should appear in search engines and AI answers.',
      url: ev.url,
    });
  }
  if (!ev.title) {
    findings.push({
      severity: 'high',
      issue: 'Missing page title',
      evidence: 'No non-empty <title> element observed',
      recommendation: 'Add a unique, descriptive 30–60 character <title> describing the page topic.',
      url: ev.url,
    });
  }
  if (!ev.description) {
    findings.push({
      severity: 'medium',
      issue: 'Missing meta description',
      evidence: 'No non-empty meta description found',
      recommendation: 'Summarise the page accurately in a meta description.',
      url: ev.url,
    });
  }
  if (ev.h1.length !== 1) {
    findings.push({
      severity: 'medium',
      issue: 'Heading structure',
      evidence: `${ev.h1.length} H1 elements`,
      recommendation: 'Use a clear main heading and logical subheadings.',
      url: ev.url,
    });
  }
  if (ev.h2.length === 0) {
    findings.push({
      severity: 'low',
      issue: 'No supporting H2 headings observed',
      evidence: '0 H2 elements in HTML',
      recommendation: 'Break key sections and buyer questions into clear H2 subheadings.',
      url: ev.url,
    });
  }
  if (!ev.canonical) {
    findings.push({
      severity: 'medium',
      issue: 'Missing canonical',
      evidence: 'No canonical link found',
      recommendation: 'Review whether a canonical URL should be declared.',
      url: ev.url,
    });
  }
  if (ev.missingAlt > 0) {
    findings.push({
      severity: 'medium',
      issue: 'Images missing alt attributes',
      evidence: `${ev.missingAlt} of ${ev.images} images lack an alt attribute`,
      recommendation: 'Add descriptive alt text for informative images and empty alt="" for decorative graphics.',
      url: ev.url,
    });
  }
  if (ev.malformedSchema > 0) {
    findings.push({
      severity: 'medium',
      issue: 'Malformed JSON-LD structured data',
      evidence: `${ev.malformedSchema} JSON-LD script block(s) failed JSON parsing`,
      recommendation: 'Validate and repair JSON-LD markup so search engines can parse your structured data.',
      url: ev.url,
    });
  } else if (ev.schemaTypes.length === 0) {
    findings.push({
      severity: 'low',
      issue: 'No structured-data type observed',
      evidence: 'No parsed @type in JSON-LD',
      recommendation: 'Add relevant, accurate structured data where applicable.',
      url: ev.url,
    });
  }
  return findings;
}

// --- 1. Website Grader: Single-page HTML Analyzer (/api/tools/website-grader/analyze) ---
export async function analyzePublicWebsite(rawUrl: string) {
  const start = Date.now();
  const page = await fetchPublicPage(rawUrl, 12000);
  const ev = parseHtmlEvidence(page);

  const checks = [
    { label: 'Page title', passed: ev.title.length > 0 },
    { label: 'Meta description', passed: ev.description.length > 0 },
    { label: 'One primary heading', passed: ev.h1.length === 1 },
    { label: 'Supporting headings', passed: ev.h2.length > 0 },
    { label: 'Canonical URL', passed: Boolean(ev.canonical) },
    { label: 'HTTPS', passed: page.finalUrl.protocol === 'https:' },
    { label: 'No noindex directive', passed: !ev.hasNoindex },
    { label: 'Image alt attributes', passed: ev.missingAlt === 0 },
    { label: 'Valid structured data', passed: ev.schemaTypes.length > 0 && ev.malformedSchema === 0 },
  ];

  const passedCount = checks.filter((c) => c.passed).length;
  const score = Math.round((passedCount / checks.length) * 100);
  const findings = buildPageFindings(ev);

  return {
    url: ev.url,
    title: ev.title,
    generatedAt: nowIso(),
    durationMs: Date.now() - start,
    score,
    ttfbMs: ev.ttfbMs,
    statusCode: ev.httpStatus,
    checks,
    findings,
    summary: {
      description: ev.description,
      h1: ev.h1.slice(0, 6),
      h2Count: ev.h2.length,
      images: ev.images,
      missingAlt: ev.missingAlt,
      canonical: ev.canonical || '',
      schemaTypes: ev.schemaTypes,
    },
    methodology:
      'Page quality score = passed checks / 9 × 100. Checks inspect the HTML returned by the website.',
    limitations:
      'One page is inspected. JavaScript is not executed. This score does not measure Lighthouse performance, Core Web Vitals, search rankings, or real-user experience.',
  };
}

// --- 2. Website Grader: Google PageSpeed Insights v5 + Live HTTP/HTML Inspection Fallback (/api/tools/website_grader/run & /lighthouse) ---
const psiInFlight = new Map<string, Promise<Record<string, unknown>>>();
const psiCache = new Map<string, { expiresAt: number; payload: Record<string, unknown> }>();
const PSI_CACHE_TTL_MS = 10 * 60 * 1000;

function formatCruxMetrics(exp: Record<string, any> | undefined) {
  if (!exp || !exp.metrics || typeof exp.metrics !== 'object' || Object.keys(exp.metrics).length === 0) {
    return null;
  }
  const summary: Record<string, unknown> = {
    overall_category: exp.overall_category || null,
    id: exp.id || null,
    metrics: {},
  };
  const metricMap = summary.metrics as Record<string, unknown>;
  for (const [key, val] of Object.entries(exp.metrics as Record<string, any>)) {
    if (!val || typeof val !== 'object') continue;
    metricMap[key] = {
      percentile: val.percentile ?? null,
      category: val.category || null,
      distributions: Array.isArray(val.distributions) ? val.distributions : undefined,
    };
  }
  return summary;
}

async function fetchGooglePageSpeedV5(
  targetUrl: string,
  device: 'mobile' | 'desktop',
  language: 'en' | 'hi',
  psKey: string,
): Promise<Record<string, any>> {
  const params = new URLSearchParams();
  params.set('url', targetUrl);
  params.set('strategy', device === 'desktop' ? 'DESKTOP' : 'MOBILE');
  params.set('locale', language);
  const requestedCategories = ['performance', 'accessibility', 'best-practices', 'seo'] as const;
  for (const cat of requestedCategories) {
    params.append('category', cat);
  }
  if (psKey) params.set('key', psKey);

  const apiUrl = `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${params.toString()}`;
  const isVercel = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
  const attemptTimeouts = psKey ? (isVercel ? [28000] : [40000, 55000]) : [isVercel ? 18000 : 25000];
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < attemptTimeouts.length; attempt++) {
    const timeoutMs = attemptTimeouts[attempt];
    let psRes: Response;
    try {
      psRes = await fetch(apiUrl, {
        signal: AbortSignal.timeout(timeoutMs),
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
    } catch (err) {
      const isTimeout =
        err instanceof Error && (err.name === 'TimeoutError' || /timeout|aborted/i.test(err.message));
      lastError = new Error(
        isTimeout
          ? 'Google PageSpeed Insights timed out while testing this URL.'
          : 'Unable to reach Google PageSpeed Insights API right now.',
      );
      if (attempt < attemptTimeouts.length - 1) continue;
      throw lastError;
    }

    let psData: Record<string, any> | null = null;
    try {
      psData = (await psRes.json()) as Record<string, any>;
    } catch {
      psData = null;
    }

    if (psRes.ok && psData?.lighthouseResult?.categories) {
      return psData;
    }

    const googleMsg = typeof psData?.error?.message === 'string' ? psData.error.message : '';
    const isTransient = psRes.status >= 500 || psRes.status === 408 || /timeout|something_went_wrong|backend/i.test(googleMsg);

    if (psRes.status === 429) {
      const quotaErr = new Error('Google PageSpeed Insights quota reached') as Error & { code?: string };
      quotaErr.code = 'PSI_QUOTA_EXCEEDED';
      throw quotaErr;
    }

    lastError = new Error(
      googleMsg
        ? `Google PageSpeed Insights error: ${googleMsg}`
        : !psRes.ok
          ? `Google PageSpeed Insights returned HTTP ${psRes.status}.`
          : 'Google PageSpeed Insights returned an incomplete Lighthouse report.',
    );

    if (isTransient && attempt < attemptTimeouts.length - 1) {
      continue;
    }
    throw lastError;
  }

  throw lastError || new Error('Google PageSpeed Insights could not complete this test.');
}

async function buildLiveHtmlWebsiteGrade(
  validatedUrl: URL,
  device: 'mobile' | 'desktop',
  language: 'en' | 'hi',
  currency: string,
): Promise<Record<string, unknown>> {
  const validatedHosts = new Set<string>([validatedUrl.hostname.toLowerCase()]);
  const page = await fetchPublicPage(validatedUrl.href, 14000, validatedHosts);
  const ev = parseHtmlEvidence(page);
  const origin = page.finalUrl.origin;
  validatedHosts.add(page.finalUrl.hostname.toLowerCase());

  // Fast non-blocking probes for robots.txt and sitemap.xml
  const [robotsOk, sitemapOk] = await Promise.all([
    fetchPublicPage(`${origin}/robots.txt`, 3000, validatedHosts, 256 * 1024)
      .then((r) => r.ok && r.html.trim().length > 0)
      .catch(() => false),
    fetchPublicPage(`${origin}/sitemap.xml`, 3000, validatedHosts, 512 * 1024)
      .then((r) => r.ok && /<(?:urlset|sitemapindex)\b/i.test(r.html))
      .catch(() => false),
  ]);

  const clampScore = (v: number) => Math.max(0, Math.min(100, Math.round(v)));
  const h = ev.headers;
  const isHttps = page.finalUrl.protocol === 'https:';
  const hasHsts = Boolean(h['strict-transport-security']);
  const hasCsp = Boolean(h['content-security-policy']);
  const hasXcto = Boolean(h['x-content-type-options']);
  const hasXfo = Boolean(h['x-frame-options']);
  const hasReferrer = Boolean(h['referrer-policy']);
  const hasCompression = /gzip|br|deflate|zstd/i.test(h['content-encoding'] || '');
  const hasCacheControl = Boolean(h['cache-control']);

  // 1. Performance score from observed HTTP timing, payload size, and head resources
  let perfScore = 100;
  if (ev.ttfbMs > 2500) perfScore -= 38;
  else if (ev.ttfbMs > 1500) perfScore -= 26;
  else if (ev.ttfbMs > 800) perfScore -= 14;
  else if (ev.ttfbMs > 400) perfScore -= 6;
  if (ev.totalMs > 4000) perfScore -= 16;
  else if (ev.totalMs > 2000) perfScore -= 8;
  const htmlKb = ev.byteLength / 1024;
  if (htmlKb > 500) perfScore -= 14;
  else if (htmlKb > 200) perfScore -= 7;
  if (ev.blockingScriptsInHead > 0) perfScore -= Math.min(20, ev.blockingScriptsInHead * 5);
  if (ev.stylesheetsInHead > 5) perfScore -= Math.min(10, (ev.stylesheetsInHead - 5) * 2);
  if (ev.redirectCount > 1) perfScore -= Math.min(10, (ev.redirectCount - 1) * 5);
  if (ev.imagesWithoutDimensions > 0) perfScore -= Math.min(10, Math.ceil(ev.imagesWithoutDimensions / 2) * 2);
  if (!hasCacheControl) perfScore -= 4;
  if (device === 'mobile' && !ev.viewport) perfScore -= 10;
  perfScore = clampScore(perfScore);

  // 2. Accessibility score from observed HTML semantics & form/media attributes
  let a11yScore = 100;
  if (!ev.htmlLang) a11yScore -= 12;
  if (!ev.viewport) a11yScore -= 10;
  if (!ev.title) a11yScore -= 10;
  if (ev.h1.length === 0) a11yScore -= 10;
  else if (ev.h1.length > 1) a11yScore -= 4;
  if (ev.missingAlt > 0) a11yScore -= Math.min(25, ev.missingAlt * 5);
  if (ev.emptyButtons > 0) a11yScore -= Math.min(16, ev.emptyButtons * 4);
  if (ev.unlabeledInputs > 0) a11yScore -= Math.min(16, ev.unlabeledInputs * 4);
  if (ev.ariaHiddenFocusableSuspect) a11yScore -= 10;
  a11yScore = clampScore(a11yScore);

  // 3. Best Practices score from HTTPS, security headers, doctype, mixed content, link hygiene
  let bpScore = 100;
  if (!isHttps) bpScore -= 30;
  if (!ev.ok) bpScore -= 25;
  if (!ev.hasDoctype) bpScore -= 8;
  if (!ev.hasCharset) bpScore -= 6;
  if (ev.mixedContentCount > 0) bpScore -= Math.min(20, ev.mixedContentCount * 5);
  if (ev.unsafeBlankLinks > 0) bpScore -= Math.min(10, ev.unsafeBlankLinks * 2);
  if (isHttps && !hasHsts) bpScore -= 6;
  if (!hasXcto) bpScore -= 5;
  if (!hasXfo && !hasCsp) bpScore -= 6;
  if (!hasReferrer) bpScore -= 4;
  bpScore = clampScore(bpScore);

  // 4. SEO score from metadata, headings, crawlability, canonical, structured data
  let seoScore = 100;
  if (!ev.ok) seoScore -= 30;
  if (ev.hasNoindex) seoScore -= 35;
  if (!ev.title) seoScore -= 18;
  else if (ev.title.length < 15 || ev.title.length > 70) seoScore -= 4;
  if (!ev.description) seoScore -= 14;
  if (ev.h1.length !== 1) seoScore -= 10;
  if (ev.h2.length === 0) seoScore -= 6;
  if (!ev.canonical) seoScore -= 8;
  if (!ev.ogTitle) seoScore -= 4;
  if (ev.missingAlt > 0) seoScore -= Math.min(8, ev.missingAlt * 2);
  if (ev.malformedSchema > 0) seoScore -= 8;
  else if (ev.schemaTypes.length === 0) seoScore -= 6;
  if (!robotsOk) seoScore -= 4;
  if (!sitemapOk) seoScore -= 4;
  seoScore = clampScore(seoScore);

  const metrics = [
    makeMetric('Performance', perfScore, 'score'),
    makeMetric('Accessibility', a11yScore, 'score'),
    makeMetric('Best Practices', bpScore, 'score'),
    makeMetric('SEO', seoScore, 'score'),
  ];

  const labMetrics = [
    {
      id: 'server-response-time',
      label: 'Server Response Time (TTFB)',
      value: ev.ttfbMs,
      unit: 'millisecond',
      display: `${ev.ttfbMs} ms`,
    },
    {
      id: 'html-download-time',
      label: 'HTML Document Load Time',
      value: ev.totalMs,
      unit: 'millisecond',
      display: `${ev.totalMs} ms`,
    },
    {
      id: 'html-document-size',
      label: 'HTML Payload Size',
      value: Math.round(ev.byteLength / 1024),
      unit: 'kilobyte',
      display: `${htmlKb.toFixed(1)} KB`,
    },
    {
      id: 'render-blocking-scripts',
      label: 'Render-Blocking Head Scripts',
      value: ev.blockingScriptsInHead,
      unit: 'number',
      display: `${ev.blockingScriptsInHead}`,
    },
    {
      id: 'head-stylesheets',
      label: 'Stylesheets in <head>',
      value: ev.stylesheetsInHead,
      unit: 'number',
      display: `${ev.stylesheetsInHead}`,
    },
    {
      id: 'redirect-hops',
      label: 'Redirect Hops',
      value: ev.redirectCount,
      unit: 'number',
      display: `${ev.redirectCount}`,
    },
  ];

  const findings: Array<{
    id: string;
    severity: 'high' | 'medium' | 'low';
    issue: string;
    evidence: string;
    recommendation: string;
    url: string;
  }> = [];

  if (ev.ttfbMs > 800) {
    findings.push({
      id: 'server-response-time',
      severity: ev.ttfbMs > 1800 ? 'high' : 'medium',
      issue: 'Slow initial server response time (TTFB)',
      evidence: `Observed TTFB was ${ev.ttfbMs} ms`,
      recommendation: 'Enable full-page caching, CDN edge caching, or optimize server-side rendering to keep TTFB under 600 ms.',
      url: ev.url,
    });
  }
  if (ev.blockingScriptsInHead > 0) {
    findings.push({
      id: 'render-blocking-resources',
      severity: ev.blockingScriptsInHead >= 3 ? 'high' : 'medium',
      issue: 'Eliminate render-blocking scripts in <head>',
      evidence: `${ev.blockingScriptsInHead} synchronous <script src> tag(s) in <head> without defer or async`,
      recommendation: 'Add defer or async attributes to non-critical head scripts so the browser can paint content faster.',
      url: ev.url,
    });
  }
  if (ev.imagesWithoutDimensions > 0) {
    findings.push({
      id: 'unsized-images',
      severity: 'medium',
      issue: 'Image elements do not have explicit width and height',
      evidence: `${ev.imagesWithoutDimensions} of ${ev.images} images lack explicit width/height attributes`,
      recommendation: 'Set width and height attributes on images to prevent layout shifts (CLS) during loading.',
      url: ev.url,
    });
  }
  if (!ev.htmlLang) {
    findings.push({
      id: 'html-has-lang',
      severity: 'medium',
      issue: '<html> element does not have a lang attribute',
      evidence: 'No lang attribute observed on root <html> tag',
      recommendation: 'Add lang="en" (or the page language code) to the <html> tag for screen readers and search engines.',
      url: ev.url,
    });
  }
  if (!ev.viewport) {
    findings.push({
      id: 'meta-viewport',
      severity: 'high',
      issue: 'Missing mobile viewport meta tag',
      evidence: 'No <meta name="viewport"> tag observed',
      recommendation: 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> for responsive mobile rendering.',
      url: ev.url,
    });
  }
  if (ev.emptyButtons > 0) {
    findings.push({
      id: 'button-name',
      severity: 'medium',
      issue: 'Buttons do not have an accessible name',
      evidence: `${ev.emptyButtons} button(s) lack visible text, aria-label, or title`,
      recommendation: 'Provide visible text or an aria-label on every interactive button.',
      url: ev.url,
    });
  }
  if (ev.unlabeledInputs > 0) {
    findings.push({
      id: 'label',
      severity: 'medium',
      issue: 'Form inputs missing accessible labels',
      evidence: `${ev.unlabeledInputs} input field(s) lack id, aria-label, placeholder, or title`,
      recommendation: 'Associate every form input with a <label> or aria-label.',
      url: ev.url,
    });
  }
  if (isHttps && !hasHsts) {
    findings.push({
      id: 'security-hsts',
      severity: 'low',
      issue: 'Missing Strict-Transport-Security (HSTS) header',
      evidence: 'No Strict-Transport-Security HTTP response header observed',
      recommendation: 'Serve an HSTS header to enforce HTTPS connections across repeat visits.',
      url: ev.url,
    });
  }
  if (!hasXfo && !hasCsp) {
    findings.push({
      id: 'security-csp-xfo',
      severity: 'low',
      issue: 'Missing Content-Security-Policy or X-Frame-Options header',
      evidence: 'Neither CSP nor X-Frame-Options header was observed',
      recommendation: 'Add a Content-Security-Policy (with frame-ancestors) or X-Frame-Options header to protect against clickjacking.',
      url: ev.url,
    });
  }
  if (ev.unsafeBlankLinks > 0) {
    findings.push({
      id: 'external-anchors-use-rel-noopener',
      severity: 'low',
      issue: 'Links opening in a new tab lack rel="noopener"',
      evidence: `${ev.unsafeBlankLinks} link(s) use target="_blank" without rel="noopener" or rel="noreferrer"`,
      recommendation: 'Add rel="noopener noreferrer" to external target="_blank" links.',
      url: ev.url,
    });
  }
  if (!hasCompression && ev.byteLength > 4096) {
    findings.push({
      id: 'uses-text-compression',
      severity: 'low',
      issue: 'Text compression header not observed on HTML response',
      evidence: 'No gzip or br Content-Encoding header reported',
      recommendation: 'Ensure your web server or CDN serves gzip or Brotli compressed HTML, CSS, and JS.',
      url: ev.url,
    });
  }
  if (!sitemapOk) {
    findings.push({
      id: 'sitemap-xml',
      severity: 'low',
      issue: 'XML sitemap not detected at /sitemap.xml',
      evidence: `No XML urlset/sitemapindex observed at ${origin}/sitemap.xml`,
      recommendation: 'Publish an XML sitemap and reference it in robots.txt for faster search indexing.',
      url: ev.url,
    });
  }

  for (const pf of buildPageFindings(ev)) {
    findings.push({
      id: pf.issue.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      ...pf,
    });
  }

  const severityOrder: Record<'high' | 'medium' | 'low', number> = { high: 0, medium: 1, low: 2 };
  findings.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);
  const topFindings = findings.slice(0, 18);

  return {
    toolId: 'website_grader',
    toolTitle: 'Website Grader',
    method: 'site_heuristic',
    methodologyVersion: '1.1.0',
    currency,
    period: 'point-in-time observation',
    inputs: { currency, url: validatedUrl.href, device, language },
    url: ev.url,
    requestedUrl: validatedUrl.href,
    finalUrl: ev.url,
    device,
    observedAt: nowIso(),
    lighthouseVersion: 'Direct Live HTTP & HTML Inspection',
    metrics,
    labMetrics,
    findings: topFindings,
    crux: {
      state: 'unavailable',
      message: 'Real-user CrUX field data requires Google PageSpeed Insights API quota; live direct HTTP and HTML checks were measured instead.',
    },
    recommendations: topFindings.slice(0, 8).map((f) => f.issue),
    methodology: [
      'Direct live HTTP & HTML inspection measuring server response time (TTFB), payload size, render-blocking head resources, security headers, accessibility attributes, and SEO markup.',
      'Google PageSpeed Insights v5 is automatically used whenever API quota is available; when public PSI quota is temporarily reached, live direct HTTP and HTML inspection completes the audit automatically without interruption.',
    ],
    assumptions: ['Only live HTTP response headers, timing measurements, and returned HTML markup were observed.'],
    warnings: [
      'Live HTTP and HTML inspection was used because Google PageSpeed Insights public quota was temporarily reached. Client-side JavaScript execution and real-user CrUX field metrics are not included in direct HTML checks.',
    ],
    dataSources: ['Direct Live HTTP & HTML Inspection'],
    cached: false,
  };
}

export async function runWebsiteGrader(inputs: Record<string, unknown>) {
  const rawUrl = String(inputs.url || '').trim();
  const device = inputs.device === 'desktop' ? 'desktop' : 'mobile';
  const language = inputs.language === 'hi' ? 'hi' : 'en';
  const currency = SUPPORTED_CURRENCIES.includes(String(inputs.currency || 'INR'))
    ? String(inputs.currency || 'INR')
    : 'INR';

  const validatedUrl = await validatePublicUrl(rawUrl);
  const psKey = (
    process.env.PAGESPEED_API_KEY ||
    process.env.GOOGLE_PAGESPEED_API_KEY ||
    process.env.PSI_API_KEY ||
    ''
  ).trim();

  const inFlightKey = `${validatedUrl.href}|${device}|${language}`;

  // Return recent cached Google PSI result (up to 10m) to preserve daily API quota on repeated tests
  const cachedPsi = psiCache.get(inFlightKey);
  if (cachedPsi && cachedPsi.expiresAt > Date.now()) {
    return {
      ...cachedPsi.payload,
      currency,
      inputs: { currency, url: validatedUrl.href, device, language },
      cached: true,
    };
  }

  // Deduplicate concurrent identical requests
  const existingInFlight = psiInFlight.get(inFlightKey);
  if (existingInFlight) {
    const sharedPayload = await existingInFlight;
    return {
      ...sharedPayload,
      currency,
      inputs: { currency, url: validatedUrl.href, device, language },
    };
  }

  const requestedCategories = ['performance', 'accessibility', 'best-practices', 'seo'] as const;

  const workPromise = (async (): Promise<Record<string, unknown>> => {
    let psData: Record<string, any> | null = null;
    try {
      psData = await fetchGooglePageSpeedV5(validatedUrl.href, device, language, psKey);
    } catch {
      // Seamlessly fall back to live HTTP + HTML grading when Google PSI quota is reached or unavailable
      return buildLiveHtmlWebsiteGrade(validatedUrl, device, language, currency);
    }

    const lh = psData.lighthouseResult;

    const cats = lh.categories as Record<string, any>;
    const audits = (lh.audits || {}) as Record<string, any>;
    const requestedUrl = String(lh.requestedUrl || validatedUrl.href);
    const finalUrl = String(lh.finalDisplayedUrl || lh.finalUrl || validatedUrl.href);
    const observedAt = String(lh.fetchTime || psData?.analysisUTCTimestamp || nowIso());
    const lighthouseVersion = String(lh.lighthouseVersion || '');

    // Exact Google PageSpeed Insights category scores (verbatim category.score * 100)
    const metrics = [
      makeMetric('Performance', cats.performance?.score != null ? Math.round(Number(cats.performance.score) * 100) : null, 'score'),
      makeMetric('Accessibility', cats.accessibility?.score != null ? Math.round(Number(cats.accessibility.score) * 100) : null, 'score'),
      makeMetric('Best Practices', cats['best-practices']?.score != null ? Math.round(Number(cats['best-practices'].score) * 100) : null, 'score'),
      makeMetric('SEO', cats.seo?.score != null ? Math.round(Number(cats.seo.score) * 100) : null, 'score'),
    ];

    // Exact Google Lighthouse 6 Core Laboratory Measurements
    const labAuditDefs: Array<[string, string, string]> = [
      ['first-contentful-paint', 'First Contentful Paint', 'millisecond'],
      ['largest-contentful-paint', 'Largest Contentful Paint', 'millisecond'],
      ['total-blocking-time', 'Total Blocking Time', 'millisecond'],
      ['cumulative-layout-shift', 'Cumulative Layout Shift', 'unitless'],
      ['speed-index', 'Speed Index', 'millisecond'],
      ['interactive', 'Time to Interactive', 'millisecond'],
    ];
    const labMetrics = labAuditDefs
      .map(([id, label, unit]) => {
        const a = audits[id];
        if (!a) return null;
        const numeric =
          typeof a.numericValue === 'number' && Number.isFinite(a.numericValue)
            ? unit === 'unitless'
              ? Number(a.numericValue.toFixed(3))
              : Math.round(a.numericValue)
            : null;
        return {
          id,
          label,
          value: numeric,
          unit,
          display: String(a.displayValue || (numeric !== null ? String(numeric) : 'Not available')),
        };
      })
      .filter(Boolean);

    // Extract failed & opportunity audits in exact Lighthouse category order via auditRefs
    const findings: Array<{
      id: string;
      severity: 'high' | 'medium' | 'low';
      issue: string;
      evidence: string;
      recommendation: string;
      url: string;
    }> = [];
    const seenAuditIds = new Set<string>();
    const orderedAudits: Array<{ audit: Record<string, any>; weight: number }> = [];

    for (const catKey of requestedCategories) {
      const refs = Array.isArray(cats[catKey]?.auditRefs) ? cats[catKey].auditRefs : [];
      for (const ref of refs) {
        const id = String(ref?.id || '');
        if (!id || seenAuditIds.has(id)) continue;
        const a = audits[id];
        if (
          !a ||
          typeof a.score !== 'number' ||
          a.score >= 0.9 ||
          a.scoreDisplayMode === 'informative' ||
          a.scoreDisplayMode === 'notApplicable' ||
          a.scoreDisplayMode === 'manual' ||
          !a.title
        ) {
          continue;
        }
        seenAuditIds.add(id);
        orderedAudits.push({ audit: a, weight: Number(ref.weight || 0) });
      }
    }

    orderedAudits
      .sort((x, y) => {
        const sDiff = Number(x.audit.score ?? 1) - Number(y.audit.score ?? 1);
        if (Math.abs(sDiff) > 0.001) return sDiff;
        return y.weight - x.weight;
      })
      .slice(0, 16)
      .forEach(({ audit: a }) => {
        const scorePct = Math.round(Number(a.score || 0) * 100);
        findings.push({
          id: String(a.id),
          severity: scorePct < 50 ? 'high' : scorePct < 80 ? 'medium' : 'low',
          issue: String(a.title),
          evidence: a.displayValue ? String(a.displayValue) : `Lighthouse audit score ${scorePct}`,
          recommendation: String(a.description || 'Review this Lighthouse audit to improve page quality.'),
          url: finalUrl,
        });
      });

    // Real Chrome UX Report (CrUX) field data returned directly by Google PageSpeed Insights v5
    const pageCrux = formatCruxMetrics(psData?.loadingExperience);
    const originCrux = !pageCrux ? formatCruxMetrics(psData?.originLoadingExperience) : null;
    const crux = pageCrux
      ? {
          state: 'observed',
          message: `Chrome UX Report (CrUX) page field data observed (${pageCrux.overall_category || 'available'}).`,
          record: pageCrux,
        }
      : originCrux
        ? {
            state: 'origin_observed',
            message: `No URL-level CrUX field data yet; showing Chrome UX Report (CrUX) origin summary (${originCrux.overall_category || 'available'}).`,
            record: originCrux,
          }
        : {
            state: 'unavailable',
            message: 'No Chrome UX Report (CrUX) real-user field data is available for this URL yet.',
          };

    const runWarnings = Array.isArray(lh.runWarnings) ? lh.runWarnings.map((w: unknown) => String(w)).filter(Boolean) : [];

    const psiResult = {
      toolId: 'website_grader',
      toolTitle: 'Website Grader',
      method: 'api_observed',
      methodologyVersion: '1.0.0',
      currency,
      period: 'point-in-time observation',
      inputs: { currency, url: validatedUrl.href, device, language },
      url: finalUrl,
      requestedUrl,
      finalUrl,
      device,
      observedAt,
      lighthouseVersion,
      metrics,
      labMetrics,
      findings,
      crux,
      recommendations: findings.slice(0, 8).map((f) => f.issue),
      methodology: [
        'Google PageSpeed Insights v5, with the four requested Lighthouse categories; category score × 100.',
        'Lighthouse Performance is measured live and can naturally vary slightly between runs due to server response timing, third-party scripts, and test datacenter routing.',
      ],
      assumptions: ['Only the returned Google PageSpeed Insights v5 Lighthouse and CrUX observations are reported.'],
      warnings: runWarnings,
      dataSources: [
        'https://developers.google.com/speed/docs/insights/v5/reference/pagespeedapi/runpagespeed',
        'Google PageSpeed Insights response',
      ],
      cached: false,
    };

    psiCache.set(inFlightKey, { expiresAt: Date.now() + PSI_CACHE_TTL_MS, payload: psiResult });
    if (psiCache.size > 100) {
      const oldestKey = psiCache.keys().next().value;
      if (oldestKey) psiCache.delete(oldestKey);
    }

    return psiResult;
  })();

  psiInFlight.set(inFlightKey, workPromise);
  try {
    return await workPromise;
  } finally {
    psiInFlight.delete(inFlightKey);
  }
}

// --- 3. SEO + AEO Multi-Page Crawler (/api/tools/seo_aeo_audit/run & /analyze) ---
function parseRobotsMeta(robotsTxt: string): { disallowed: string[]; sitemaps: string[] } {
  const disallowed: string[] = [];
  const sitemaps: string[] = [];
  let inGlobalAgent = false;
  for (const rawLine of robotsTxt.split(/\r?\n/)) {
    const line = rawLine.split('#')[0].trim();
    if (!line) continue;
    const [rawKey, ...rest] = line.split(':');
    const key = rawKey.trim().toLowerCase();
    const val = rest.join(':').trim();
    if (key === 'user-agent') {
      inGlobalAgent = val === '*';
    } else if (inGlobalAgent && key === 'disallow' && val) {
      disallowed.push(val);
    } else if (key === 'sitemap' && /^https?:\/\//i.test(val)) {
      sitemaps.push(val);
    }
  }
  return { disallowed, sitemaps };
}

function isDisallowedByRobots(pathname: string, disallowed: string[]): boolean {
  return disallowed.some((rule) => rule !== '/' && pathname.startsWith(rule));
}

const SKIP_PATH_RE =
  /(\/wp-json\/|\/wp-admin\/|\/wp-login\.php|\/xmlrpc\.php|\/feed\/?$|\/comments\/feed\/?$|\/cdn-cgi\/|\.(?:jpg|jpeg|png|gif|webp|svg|ico|pdf|zip|rar|mp4|mp3|wav|woff2?|ttf|eot|css|js|xml|json|txt)(\?|$))/i;

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'mc_cid',
  'mc_eid',
  'replytocom',
]);

function canonicalCrawlKey(raw: string, normalizeOrigin?: { acceptedOrigins: Set<string>; canonicalOrigin: string }): { key: string; href: string } | null {
  try {
    const parsed = new URL(raw);
    if (!['http:', 'https:'].includes(parsed.protocol)) return null;
    if (SKIP_PATH_RE.test(parsed.pathname)) return null;
    if (normalizeOrigin) {
      if (!normalizeOrigin.acceptedOrigins.has(parsed.origin)) return null;
      if (parsed.origin !== normalizeOrigin.canonicalOrigin) {
        const canon = new URL(normalizeOrigin.canonicalOrigin);
        parsed.protocol = canon.protocol;
        parsed.host = canon.host;
      }
    }
    parsed.hash = '';
    for (const k of [...parsed.searchParams.keys()]) {
      if (TRACKING_PARAMS.has(k.toLowerCase())) parsed.searchParams.delete(k);
    }
    parsed.searchParams.sort();
    const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';
    const key = `${parsed.origin}${cleanPath}${parsed.search}`;
    return { key, href: parsed.href };
  } catch {
    return null;
  }
}

function buildSeoPageRecord(
  ev: ParsedPageEvidence,
  phrase: string,
): {
  pageRecord: Record<string, unknown>;
  pageFindings: Array<{ severity: 'high' | 'medium' | 'low'; issue: string; evidence: string; recommendation: string; url: string }>;
} {
  const pageFindings = buildPageFindings(ev);
  const phraseLower = phrase.toLowerCase();
  const phrasePresence = phrase
    ? {
        phrase,
        title: ev.title.toLowerCase().includes(phraseLower),
        headings: [...ev.h1, ...ev.h2].some((h) => h.toLowerCase().includes(phraseLower)),
      }
    : undefined;

  const aeoChecks = [
    { check: 'Successful HTTP response', pass: ev.ok },
    { check: 'No observed noindex directive', pass: !ev.hasNoindex },
    { check: 'Title and meta description present', pass: ev.title.length > 0 && ev.description.length > 0 },
    { check: 'Main heading and supporting headings', pass: ev.h1.length === 1 && ev.h2.length > 0 },
    { check: 'Answer-oriented headings observed', pass: ev.hasQuestionHeadings },
    { check: 'Parseable structured data observed', pass: ev.schemaTypes.length > 0 && ev.malformedSchema === 0 },
  ];

  const pageRecord = {
    url: ev.url,
    httpStatus: ev.httpStatus,
    title: ev.title,
    description: ev.description,
    h1: ev.h1.slice(0, 6),
    h2: ev.h2.slice(0, 10),
    canonical: ev.canonical,
    robots: ev.robots,
    images: ev.images,
    missingAlt: ev.missingAlt,
    emptyAlt: ev.emptyAlt,
    ...(phrasePresence ? { phrasePresence } : {}),
    internalLinks: ev.internalLinks.slice(0, 30),
    schemaTypes: ev.schemaTypes,
    malformedSchema: ev.malformedSchema,
    findings: pageFindings,
    aeo: { checks: aeoChecks },
  };

  return { pageRecord, pageFindings };
}

async function crawlSeoQueue(opts: {
  origin: string;
  acceptedOrigins: Set<string>;
  validatedHosts: Set<string>;
  disallowedRules: string[];
  phrase: string;
  pageLimit: number;
  timeBudgetMs: number;
  startedAt: number;
  initialQueue: Array<{ key: string; href: string }>;
  visitedKeys: Set<string>;
  inspectedFinalKeys: Set<string>;
  discoveredKeys: Map<string, string>;
  pages: Array<Record<string, unknown>>;
  allFindings: Array<{ severity: 'high' | 'medium' | 'low'; issue: string; evidence: string; recommendation: string; url: string }>;
  allSchemaTypes: Set<string>;
  startNormKey?: string;
}) {
  const {
    origin,
    acceptedOrigins,
    validatedHosts,
    disallowedRules,
    phrase,
    pageLimit,
    timeBudgetMs,
    startedAt,
    initialQueue: queue,
    visitedKeys,
    inspectedFinalKeys,
    discoveredKeys,
    pages,
    allFindings,
    allSchemaTypes,
    startNormKey,
  } = opts;

  const normCfg = { acceptedOrigins, canonicalOrigin: origin };
  const skippedPages: Array<{ url: string; reason: string }> = [];
  const robotsExcluded: string[] = [];
  const retryQueue: Array<{ key: string; href: string; reason: string }> = [];

  let currentConcurrency = 12;
  let fastCount = 0;
  let slowOrErrorCount = 0;
  let totalTtfb = 0;
  let measuredPages = 0;
  let rateLimited = false;

  const isTransientError = (status?: number, err?: unknown): boolean => {
    if (status === 429 || status === 502 || status === 503 || status === 504 || status === 520 || status === 522 || status === 524) {
      return true;
    }
    const msg = err instanceof Error ? err.message : String(err || '');
    return /timeout|aborted|abort|econnreset|etimedout|eai_again|socket|fetch failed|network|temporarily/i.test(msg);
  };

  const inspectOne = async (item: { key: string; href: string }, isRetry: boolean) => {
    const parsedTarget = new URL(item.href);
    if (item.key !== startNormKey && isDisallowedByRobots(parsedTarget.pathname, disallowedRules)) {
      discoveredKeys.delete(item.key);
      robotsExcluded.push(item.href);
      return;
    }
    try {
      const elapsed = Date.now() - startedAt;
      const remainingMs = Math.max(2500, timeBudgetMs - elapsed);
      const perPageTimeout = isRetry ? Math.min(14000, remainingMs) : Math.min(9000, remainingMs);
      if (isRetry && rateLimited) {
        await new Promise((r) => setTimeout(r, 250));
      }

      const fetched = await fetchPublicPage(item.href, perPageTimeout, validatedHosts, 1024 * 1024);

      if (fetched.status === 429) {
        rateLimited = true;
        slowOrErrorCount++;
        currentConcurrency = Math.max(4, Math.min(currentConcurrency, 5));
        if (!isRetry) {
          retryQueue.push({ key: item.key, href: item.href, reason: 'HTTP 429 Too Many Requests' });
          return;
        }
      } else if (!isRetry && isTransientError(fetched.status)) {
        slowOrErrorCount++;
        currentConcurrency = Math.max(5, Math.min(currentConcurrency, 6));
        retryQueue.push({ key: item.key, href: item.href, reason: `HTTP ${fetched.status}` });
        return;
      }

      if (fetched.contentType && !/text\/html|application\/xhtml/i.test(fetched.contentType)) {
        discoveredKeys.delete(item.key);
        return;
      }

      // Adaptive concurrency tuning based on live server latency
      totalTtfb += fetched.ttfbMs;
      measuredPages++;
      const avgTtfb = totalTtfb / measuredPages;
      if (fetched.ttfbMs < 400 && slowOrErrorCount === 0) {
        fastCount++;
        if (fastCount >= 6 && currentConcurrency < 20) {
          currentConcurrency = 20;
        }
      } else if (avgTtfb > 1500 || fetched.ttfbMs > 3000) {
        currentConcurrency = Math.max(6, Math.min(currentConcurrency, 8));
      }

      const finalNorm = canonicalCrawlKey(fetched.finalUrl.href, normCfg);
      if (!finalNorm) {
        // Redirected off-site or to a non-HTML asset
        discoveredKeys.delete(item.key);
        return;
      }
      if (inspectedFinalKeys.has(finalNorm.key)) {
        // Redirected to a page already inspected — deduplicate cleanly
        discoveredKeys.delete(item.key);
        return;
      }
      inspectedFinalKeys.add(finalNorm.key);
      if (finalNorm.key !== item.key) {
        discoveredKeys.delete(item.key);
        discoveredKeys.set(finalNorm.key, finalNorm.href);
        visitedKeys.add(finalNorm.key);
      }

      const ev = parseHtmlEvidence(fetched);
      ev.schemaTypes.forEach((t) => allSchemaTypes.add(t));

      for (const link of ev.internalLinks) {
        if (discoveredKeys.size >= pageLimit) break;
        const norm = canonicalCrawlKey(link, normCfg);
        if (norm && !discoveredKeys.has(norm.key) && !visitedKeys.has(norm.key) && !inspectedFinalKeys.has(norm.key)) {
          const parsedLink = new URL(norm.href);
          if (isDisallowedByRobots(parsedLink.pathname, disallowedRules)) continue;
          discoveredKeys.set(norm.key, norm.href);
          queue.push(norm);
        }
      }

      const { pageRecord, pageFindings } = buildSeoPageRecord(ev, phrase);
      pages.push(pageRecord);
      allFindings.push(...pageFindings);
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Request failed';
      slowOrErrorCount++;
      currentConcurrency = Math.max(5, Math.min(currentConcurrency, 6));
      if (!isRetry && isTransientError(undefined, err)) {
        retryQueue.push({ key: item.key, href: item.href, reason });
      } else {
        skippedPages.push({ url: item.href, reason });
      }
    }
  };

  // Pass 1: Dynamic worker pool across all discovered public pages
  let inFlight = 0;
  // Reserve 20% of time budget (min 6s, max 12s) for retry recovery pass when retries exist
  const mainPassBudgetMs = Math.max(timeBudgetMs - 9000, Math.round(timeBudgetMs * 0.8));

  await new Promise<void>((resolve) => {
    const pump = () => {
      const elapsed = Date.now() - startedAt;
      const effectiveBudget = retryQueue.length > 0 ? mainPassBudgetMs : timeBudgetMs;
      while (
        inFlight < currentConcurrency &&
        queue.length > 0 &&
        pages.length + inFlight < pageLimit &&
        elapsed < effectiveBudget
      ) {
        const next = queue.shift()!;
        if (visitedKeys.has(next.key) || inspectedFinalKeys.has(next.key)) continue;
        visitedKeys.add(next.key);
        inFlight++;
        inspectOne(next, false)
          .catch(() => {})
          .finally(() => {
            inFlight--;
            pump();
          });
      }
      if (inFlight === 0) resolve();
    };
    pump();
  });

  // Pass 2: Gentle retry pass for any transiently timed-out / rate-limited pages
  if (retryQueue.length > 0 && Date.now() - startedAt < timeBudgetMs - 1500) {
    const retryConcurrency = rateLimited ? 2 : 4;
    let retryInFlight = 0;
    await new Promise<void>((resolve) => {
      const pumpRetry = () => {
        while (
          retryInFlight < retryConcurrency &&
          retryQueue.length > 0 &&
          pages.length + retryInFlight < pageLimit &&
          Date.now() - startedAt < timeBudgetMs
        ) {
          const next = retryQueue.shift()!;
          if (inspectedFinalKeys.has(next.key)) continue;
          retryInFlight++;
          inspectOne(next, true)
            .catch(() => {})
            .finally(() => {
              retryInFlight--;
              pumpRetry();
            });
        }
        if (retryInFlight === 0) resolve();
      };
      pumpRetry();
    });
  }

  // Any retries still left when time budget expired go back into remaining queue so continuation can finish them
  for (const r of retryQueue) {
    if (!inspectedFinalKeys.has(r.key)) {
      visitedKeys.delete(r.key);
      queue.unshift({ key: r.key, href: r.href });
    }
  }

  const remainingUrls = queue
    .filter((u) => !visitedKeys.has(u.key) && !inspectedFinalKeys.has(u.key))
    .map((u) => u.href);

  return { skippedPages, robotsExcluded, remainingUrls };
}

export async function runSeoAeoAudit(inputs: Record<string, unknown>) {
  const rawUrl = String(inputs.url || '').trim();
  const phrase = String(inputs.phrase || '').trim();
  const locale = String(inputs.locale || 'India').trim();
  const currency = SUPPORTED_CURRENCIES.includes(String(inputs.currency || 'INR'))
    ? String(inputs.currency || 'INR')
    : 'INR';

  const startUrl = await validatePublicUrl(rawUrl);
  const validatedHosts = new Set<string>([startUrl.hostname.toLowerCase()]);
  const isVercel = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
  const pageLimit = Math.min(1000, Math.max(1, Number(inputs.crawlLimit) || 500));
  const timeBudgetMs = isVercel ? 44000 : 120000;
  const startedAt = Date.now();

  // 1. Fetch the submitted URL FIRST to resolve canonical origin (http->https, apex<->www)
  let initialFetched: FetchedHttpPage;
  try {
    initialFetched = await fetchPublicPage(startUrl.href, 12000, validatedHosts, 1024 * 1024);
  } catch {
    initialFetched = await fetchPublicPage(startUrl.href, 14000, validatedHosts, 1024 * 1024);
  }

  const origin = initialFetched.finalUrl.origin;
  validatedHosts.add(initialFetched.finalUrl.hostname.toLowerCase());
  const acceptedOrigins = new Set<string>([startUrl.origin, origin]);
  const normCfg = { acceptedOrigins, canonicalOrigin: origin };

  // 2. Fetch robots.txt and XML sitemaps in parallel (discovering up to 30 child sitemaps)
  let robotsStatus: number | null = null;
  let disallowedRules: string[] = [];
  let declaredSitemaps: string[] = [];
  let sitemapStatus: number | null = null;
  let sitemapXmlObserved = false;
  let sitemapUrl = `${origin}/sitemap.xml`;
  const sitemapUrls: string[] = [];
  const childSitemaps: string[] = [];
  const fetchedSitemaps = new Set<string>();

  const extractSitemapLocs = (xml: string) => {
    const isIndex = /<sitemapindex\b/i.test(xml);
    const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => decodeHtmlEntities(m[1]));
    for (const loc of locs) {
      try {
        const u = new URL(loc);
        if (!acceptedOrigins.has(u.origin)) continue;
        if (u.origin !== origin) {
          const canon = new URL(origin);
          u.protocol = canon.protocol;
          u.host = canon.host;
        }
        if (isIndex || /\.xml(\?|$)/i.test(u.pathname)) {
          if (!childSitemaps.includes(u.href) && !fetchedSitemaps.has(u.href) && childSitemaps.length < 30) {
            childSitemaps.push(u.href);
          }
        } else {
          sitemapUrls.push(u.href);
        }
      } catch {
        // ignore malformed loc
      }
    }
  };

  try {
    const r = await fetchPublicPage(`${origin}/robots.txt`, 4500, validatedHosts, 512 * 1024);
    robotsStatus = r.status;
    if (r.ok && r.html) {
      const parsedRobots = parseRobotsMeta(r.html);
      disallowedRules = parsedRobots.disallowed;
      declaredSitemaps = parsedRobots.sitemaps
        .map((s) => {
          try {
            const u = new URL(s);
            if (!acceptedOrigins.has(u.origin)) return null;
            if (u.origin !== origin) {
              const canon = new URL(origin);
              u.protocol = canon.protocol;
              u.host = canon.host;
            }
            return u.href;
          } catch {
            return null;
          }
        })
        .filter((s): s is string => Boolean(s));
    }
  } catch {
    robotsStatus = null;
  }

  sitemapUrl = declaredSitemaps[0] || `${origin}/sitemap.xml`;
  const candidateSitemaps = [
    ...new Set([
      ...declaredSitemaps,
      `${origin}/sitemap.xml`,
      `${origin}/sitemap_index.xml`,
      `${origin}/wp-sitemap.xml`,
    ]),
  ];

  // Probe candidate sitemaps in parallel so missing defaults don't waste 10s sequentially
  const candidateResults = await Promise.all(
    candidateSitemaps.map(async (cand) => {
      fetchedSitemaps.add(cand);
      try {
        const r = await fetchPublicPage(cand, 4500, validatedHosts, 2 * 1024 * 1024);
        return { cand, r };
      } catch {
        return { cand, r: null };
      }
    }),
  );

  for (const { cand, r } of candidateResults) {
    if (!r) continue;
    if (sitemapStatus === null) sitemapStatus = r.status;
    if (r.ok && /<(?:urlset|sitemapindex)\b/i.test(r.html)) {
      if (!sitemapXmlObserved) {
        sitemapXmlObserved = true;
        sitemapUrl = cand;
        sitemapStatus = r.status;
      }
      extractSitemapLocs(r.html);
    }
  }

  // Fetch all discovered child sitemaps (including nested indexes) in concurrent batches of 8
  let childIdx = 0;
  while (childIdx < childSitemaps.length && childIdx < 30 && Date.now() - startedAt < Math.min(12000, timeBudgetMs * 0.35)) {
    const batch = childSitemaps.slice(childIdx, childIdx + 8);
    childIdx += batch.length;
    await Promise.all(
      batch.map(async (child) => {
        if (fetchedSitemaps.has(child)) return;
        fetchedSitemaps.add(child);
        try {
          const r = await fetchPublicPage(child, 5000, validatedHosts, 2 * 1024 * 1024);
          if (r.ok && /<(?:urlset|sitemapindex)\b/i.test(r.html)) {
            extractSitemapLocs(r.html);
          }
        } catch {
          // ignore failing child sitemap
        }
      }),
    );
  }

  // 3. Seed crawl state from already-fetched landing page + all discovered sitemap URLs
  const startNorm = canonicalCrawlKey(initialFetched.finalUrl.href, normCfg) || {
    key: initialFetched.finalUrl.href,
    href: initialFetched.finalUrl.href,
  };
  const discoveredKeys = new Map<string, string>([[startNorm.key, startNorm.href]]);
  const visitedKeys = new Set<string>([startNorm.key]);
  const inspectedFinalKeys = new Set<string>([startNorm.key]);
  const queue: Array<{ key: string; href: string }> = [];
  const pages: Array<Record<string, unknown>> = [];
  const allFindings: Array<{ severity: 'high' | 'medium' | 'low'; issue: string; evidence: string; recommendation: string; url: string }> = [];
  const allSchemaTypes = new Set<string>();

  const initialEv = parseHtmlEvidence(initialFetched);
  initialEv.schemaTypes.forEach((t) => allSchemaTypes.add(t));
  const { pageRecord: initialRecord, pageFindings: initialFindings } = buildSeoPageRecord(initialEv, phrase);
  pages.push(initialRecord);
  allFindings.push(...initialFindings);

  const enqueueUrl = (raw: string) => {
    if (discoveredKeys.size >= pageLimit) return;
    const norm = canonicalCrawlKey(raw, normCfg);
    if (!norm || discoveredKeys.has(norm.key) || visitedKeys.has(norm.key) || inspectedFinalKeys.has(norm.key)) return;
    try {
      const parsed = new URL(norm.href);
      if (isDisallowedByRobots(parsed.pathname, disallowedRules)) return;
    } catch {
      return;
    }
    discoveredKeys.set(norm.key, norm.href);
    queue.push(norm);
  };

  for (const su of sitemapUrls) enqueueUrl(su);
  for (const link of initialEv.internalLinks) enqueueUrl(link);

  // 4. Crawl all remaining discovered same-origin public pages with adaptive concurrency & automatic retries
  const { skippedPages, robotsExcluded, remainingUrls } = await crawlSeoQueue({
    origin,
    acceptedOrigins,
    validatedHosts,
    disallowedRules,
    phrase,
    pageLimit,
    timeBudgetMs,
    startedAt,
    initialQueue: queue,
    visitedKeys,
    inspectedFinalKeys,
    discoveredKeys,
    pages,
    allFindings,
    allSchemaTypes,
    startNormKey: startNorm.key,
  });

  const discoveredCount = pages.length + remainingUrls.length + skippedPages.length;
  const complete = remainingUrls.length === 0 && skippedPages.length === 0;

  // Deduplicate recommendation advice cleanly
  const recSet = new Set<string>();
  for (const f of allFindings) {
    recSet.add(`${f.issue}: ${f.recommendation}`);
  }
  if (phrase && !pages.some((p: any) => p.phrasePresence?.title || p.phrasePresence?.headings)) {
    recSet.add(`Include "${phrase}" naturally in your target page title and primary H1/H2 headings where relevant.`);
  }
  if (!sitemapXmlObserved) {
    recSet.add('Publish a valid XML sitemap at /sitemap.xml so search crawlers and AI indexers discover all key pages.');
  }

  return {
    toolId: 'seo_aeo_audit',
    method: 'site_heuristic',
    methodologyVersion: '1.1.0',
    currency,
    period: 'point-in-time observation',
    inputs: { currency, url: initialFetched.finalUrl.href, phrase, locale },
    url: initialFetched.finalUrl.href,
    phrase,
    locale,
    metrics: [
      makeMetric('Pages inspected', pages.length, 'number'),
      makeMetric('Pages discovered', discoveredCount, 'number'),
      makeMetric('Evidence findings', allFindings.length, 'number'),
      makeMetric('Structured data types observed', allSchemaTypes.size, 'number'),
    ],
    coverage: {
      mode: 'automatic_same_site',
      complete,
      inspected: pages.length,
      discovered: discoveredCount,
      skipped: skippedPages.length,
      remaining: remainingUrls.length,
      remainingUrls: remainingUrls.slice(0, 25),
      pendingUrls: remainingUrls.slice(0, pageLimit),
      skippedPages: skippedPages.slice(0, 25),
      robotsExcludedCount: robotsExcluded.length,
      pageLimit,
      timeBudgetSeconds: Math.round(timeBudgetMs / 1000),
      discoveryTruncated: remainingUrls.length > 0,
      ...(remainingUrls.length > 0
        ? {
            continuation: {
              origin,
              disallowedRules: disallowedRules.slice(0, 100),
              inspectedUrls: [...inspectedFinalKeys].slice(0, pageLimit),
            },
          }
        : {}),
    },
    pages,
    findings: allFindings.slice(0, 500),
    robots: [{ origin, status: robotsStatus }],
    sitemap: {
      url: sitemapUrl,
      status: sitemapStatus,
      xmlObserved: sitemapXmlObserved,
      unavailable: sitemapStatus === null,
      reason: sitemapStatus === null ? 'Unable to fetch sitemap.xml' : null,
    },
    recommendations: [...recSet].slice(0, 15),
    methodology: [
      'Automatically resolves canonical redirects, follows same-origin public links, robots.txt sitemap directives, and XML sitemaps (including sitemap indexes), with DNS-pinned public addresses and checked redirects.',
      `Inspects up to ${pageLimit} discovered public pages across the entire website with adaptive concurrency and automatic retry recovery for slow pages.`,
      'Page checks report evidence from the HTML and response headers (title, meta description, H1/H2 structure, canonical, robots, image alt attributes, JSON-LD structured data, and answer-oriented headings).',
    ],
    assumptions: ['Only the returned provider data or fetched public pages were observed.'],
    warnings: [
      'JavaScript is not executed during HTML inspection. Search rankings, organic traffic, and third-party AI citations are not directly measured from HTML alone.',
    ],
    dataSources: ['Public HTTP HTML & Sitemap Inspection'],
  };
}

export async function runSeoAeoAuditBatch(inputs: Record<string, unknown>) {
  const rawOrigin = String(inputs.origin || '').trim();
  const originUrl = await validatePublicUrl(rawOrigin);
  const origin = originUrl.origin;
  const validatedHosts = new Set<string>([originUrl.hostname.toLowerCase()]);
  const acceptedOrigins = new Set<string>([origin]);
  const normCfg = { acceptedOrigins, canonicalOrigin: origin };

  const phrase = String(inputs.phrase || '').trim();
  const disallowedRules = Array.isArray(inputs.disallowedRules)
    ? inputs.disallowedRules.map((r) => String(r)).slice(0, 100)
    : [];
  const alreadyInspected = Array.isArray(inputs.inspectedUrls)
    ? inputs.inspectedUrls.map((u) => String(u)).slice(0, 1000)
    : [];
  const rawUrls = Array.isArray(inputs.urls)
    ? inputs.urls.map((u) => String(u)).slice(0, 1000)
    : [];

  const isVercel = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
  const pageLimit = Math.min(1000, Math.max(1, Number(inputs.crawlLimit) || 500));
  const timeBudgetMs = isVercel ? 42000 : 90000;
  const startedAt = Date.now();

  const visitedKeys = new Set<string>();
  const inspectedFinalKeys = new Set<string>();
  const discoveredKeys = new Map<string, string>();

  for (const u of alreadyInspected) {
    const norm = canonicalCrawlKey(u, normCfg);
    if (norm) {
      visitedKeys.add(norm.key);
      inspectedFinalKeys.add(norm.key);
      discoveredKeys.set(norm.key, norm.href);
    }
  }

  const queue: Array<{ key: string; href: string }> = [];
  for (const u of rawUrls) {
    if (discoveredKeys.size >= pageLimit) break;
    const norm = canonicalCrawlKey(u, normCfg);
    if (norm && !discoveredKeys.has(norm.key) && !inspectedFinalKeys.has(norm.key)) {
      discoveredKeys.set(norm.key, norm.href);
      queue.push(norm);
    }
  }

  const pages: Array<Record<string, unknown>> = [];
  const allFindings: Array<{ severity: 'high' | 'medium' | 'low'; issue: string; evidence: string; recommendation: string; url: string }> = [];
  const allSchemaTypes = new Set<string>();

  const { skippedPages, robotsExcluded, remainingUrls } = await crawlSeoQueue({
    origin,
    acceptedOrigins,
    validatedHosts,
    disallowedRules,
    phrase,
    pageLimit,
    timeBudgetMs,
    startedAt,
    initialQueue: queue,
    visitedKeys,
    inspectedFinalKeys,
    discoveredKeys,
    pages,
    allFindings,
    allSchemaTypes,
  });

  return {
    pages,
    findings: allFindings,
    schemaTypes: [...allSchemaTypes],
    skippedPages,
    robotsExcludedCount: robotsExcluded.length,
    remainingUrls,
    inspectedUrls: [...inspectedFinalKeys].slice(0, pageLimit),
  };
}

// --- Pure TypeScript valid PDF 1.4 generator (zero external dependencies) ---
function escapePdfText(text: string): string {
  return String(text || '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

export function generateSimplePdf(title: string, lines: string[]): Buffer {
  const safeLines = [
    'NATTON DIGITAL — GROWTH TOOL REPORT',
    title,
    `Generated: ${new Date().toUTCString()}`,
    '------------------------------------------------------------------------',
    ...lines,
  ]
    .flatMap((line) => {
      const cleaned = String(line || '').trim();
      if (!cleaned) return [''];
      const chunks: string[] = [];
      for (let i = 0; i < cleaned.length; i += 88) {
        chunks.push(cleaned.slice(i, i + 88));
      }
      return chunks;
    })
    .slice(0, 52);

  const ops = ['BT', '/F1 11 Tf', '48 760 Td', '14 TL'];
  safeLines.forEach((line, idx) => {
    if (idx === 0) {
      ops.push(`(${escapePdfText(line)}) Tj`);
    } else {
      ops.push(`T* (${escapePdfText(line)}) Tj`);
    }
  });
  ops.push('ET');
  const stream = ops.join('\n');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}
