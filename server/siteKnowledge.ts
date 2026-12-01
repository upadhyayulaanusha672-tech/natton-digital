import { db, type RecordRow } from './db.ts';
import { listGrowthTools } from './toolsEngine.ts';

export interface SiteKnowledgeEntry {
  path: string;
  title: string;
  section: string;
  content: string;
}

const STATIC_SITE_ENTRIES: SiteKnowledgeEntry[] = [
  {
    path: '/',
    title: 'Natton Digital — Home',
    section: 'Company Overview',
    content:
      'Natton Digital is a Digital Marketing & AI Automation consultancy based in Hubballi (Hubli), Karnataka, India, serving MSMEs, SMBs, growing teams, and enterprise departments across India (including Hubballi and Dharwad). We plan and deliver websites, SEO, paid campaigns, CRM and communication integrations, and supervised AI workflows around clear business objectives.',
  },
  {
    path: '/about',
    title: 'About Natton Digital',
    section: 'Company Overview',
    content:
      'Natton Digital combines digital marketing, website engineering, CRM follow-up systems, and supervised AI workflows. Every engagement starts with a clear agreed scope, named owners, and practical handover or ongoing support—never vague promises or unverified guarantees.',
  },
  {
    path: '/our-process',
    title: 'How We Work — Our Process',
    section: 'Process',
    content:
      'Our 4-step delivery model: (1) Discover — understand your business, customers, and bottlenecks and agree the first priority; (2) Plan — agree deliverables, ownership, review checkpoints, and third-party dependencies before work begins; (3) Build — create or improve agreed pages, campaigns, CRM connections, or supervised AI workflows and review them together; (4) Grow / Scale — review real indicators and decide whether to expand, refine, or keep steady.',
  },
  {
    path: '/contact',
    title: 'Contact Natton Digital',
    section: 'Contact & Office',
    content:
      'Office address: First Floor, Pride Icon, 37, Gokul Rd, Chaithanya Nagar, Rajendra Nagar, Hubballi, Karnataka 580030, India. Phone & WhatsApp: +91 77955 12223. Email: info@nattondigital.com. Working days: Monday to Saturday (for an office visit or consultation, confirm a time with our team). Pricing depends on scope, channels, and systems involved; we share a clear written scope separating agency work from third-party subscriptions or ad spend before work begins.',
  },
  {
    path: '/services',
    title: 'Digital Marketing Services',
    section: 'Services',
    content:
      'Natton Digital provides 12 core digital marketing and web services for MSMEs and SMBs: Website Design & Development, Search Engine Optimization (SEO), Google Business Profile (GMB/GBP) Optimisation, PPC & Google Ads Management, Social Media Marketing, Meta Ads (Facebook & Instagram), Content Marketing & Blogging, AEO & AI Search Optimization (AEO/GEO), Graphic Design & Branding, Email Marketing & Automation, E-commerce Website Development, and Analytics & Conversion Rate Optimization (CRO).',
  },
  {
    path: '/services/website-development',
    title: 'Website Design & Development',
    section: 'Services',
    content:
      'We design and build fast, mobile-ready business websites structured around clear buyer journeys, technical SEO foundations, accessibility, and direct enquiry capture connected to your follow-up workflow.',
  },
  {
    path: '/services/seo-services',
    title: 'Search Engine Optimization (SEO)',
    section: 'Services',
    content:
      'Technical SEO, on-page structure, local search improvements, and useful customer-focused content that make priority services easier to find in organic search and connect traffic with real enquiries.',
  },
  {
    path: '/services/google-business-profile',
    title: 'Google Business Profile Optimisation & Management',
    section: 'Services',
    content:
      'Setup, optimisation, and ongoing management of your Google Business Profile categories, service descriptions, local updates, review workflows, and call tracking so nearby customers can find and contact you easily.',
  },
  {
    path: '/services/ppc-google-ads',
    title: 'PPC & Google Ads Management',
    section: 'Services',
    content:
      'Structured Google Ads search and performance campaigns focused on high-intent enquiries, clean conversion tracking, landing-page alignment, and transparent ad-spend reporting.',
  },
  {
    path: '/services/social-media-marketing',
    title: 'Social Media Marketing & Management',
    section: 'Services',
    content:
      'Consistent social media calendars, visual assets, and community workflows across Instagram, LinkedIn, and Facebook aligned with your brand positioning and enquiry goals.',
  },
  {
    path: '/services/meta-ads',
    title: 'Meta Ads (Facebook & Instagram)',
    section: 'Services',
    content:
      'Targeted Facebook and Instagram ad campaigns paired with structured creative testing, lead form routing, and CRM follow-up so ad enquiries become real customer conversations.',
  },
  {
    path: '/services/content-marketing',
    title: 'Content Marketing & Blogging',
    section: 'Services',
    content:
      'Practical service pages, buyer guides, and SEO articles grounded in real customer questions to strengthen organic discovery, authority, and buyer trust.',
  },
  {
    path: '/services/aeo-ai-search',
    title: 'AEO & AI Search Optimization (AEO / GEO)',
    section: 'Services',
    content:
      'Answer Engine Optimization (AEO) and Generative Engine Optimization (GEO) structure your pages with clear verifiable answers, clean heading hierarchies, and accurate JSON-LD schema so both search engines and AI assistants represent your business accurately.',
  },
  {
    path: '/services/graphic-design-branding',
    title: 'Graphic Design & Branding',
    section: 'Services',
    content:
      'Cohesive visual identities, logos, brand guidelines, and marketing collateral so your business looks sharp and trustworthy across web, social, and print.',
  },
  {
    path: '/services/email-marketing',
    title: 'Email Marketing & Lifecycle Automation',
    section: 'Services',
    content:
      'Opted-in email campaigns, welcome sequences, newsletters, and CRM-triggered follow-ups that keep prospects informed cleanly without spam.',
  },
  {
    path: '/services/ecommerce-development',
    title: 'E-commerce Website Development',
    section: 'Services',
    content:
      'Reliable e-commerce storefronts with organised product catalogues, smooth mobile checkout flows, B2B quotation/enquiry options, and analytics tracking.',
  },
  {
    path: '/services/analytics-cro',
    title: 'Analytics & Conversion Rate Optimization (CRO)',
    section: 'Services',
    content:
      'Reliable GA4, Google Tag Manager, and CRM attribution setup paired with landing-page conversion improvements so you can see which channels produce real enquiries.',
  },
  {
    path: '/products',
    title: 'Products & AI Platforms',
    section: 'Products',
    content:
      'Natton Digital builds and implements 8 product modules: AI Marketing SaaS, CRM & AI Automation SaaS, Conversational AI Hub (NatChat), WhatsApp Automation, AI Calling Agents (NatiVox), Cloud Telephony Platform, RCS Messaging Platform, and AI Agents & Automation.',
  },
  {
    path: '/products/ai-marketing-saas',
    title: 'AI Marketing SaaS',
    section: 'Products',
    content:
      'Coordinated AI-assisted campaign planning, content workflows, landing-page optimisation, and cross-channel marketing reporting.',
  },
  {
    path: '/products/crm-ai-automation',
    title: 'CRM & AI Automation SaaS',
    section: 'Products',
    content:
      'Organise customer records, pipeline stages, response ownership, automated reminders, and enquiry handovers so no lead is lost between channels.',
  },
  {
    path: '/products/conversational-ai',
    title: 'Conversational AI Hub (NatChat)',
    section: 'Products',
    content:
      'NatChat unifies website chat and messaging conversations with guided answers, lead qualification, appointment requests, and smooth handover to human team members.',
  },
  {
    path: '/products/whatsapp-automation',
    title: 'WhatsApp Automation',
    section: 'Products',
    content:
      'Route opted-in WhatsApp enquiries, send approved template messages, confirm bookings and reminders, handle support FAQs, and sync conversations with your CRM in line with WhatsApp channel policies.',
  },
  {
    path: '/products/ai-calling-agents',
    title: 'AI Calling Agents (NatiVox)',
    section: 'Products',
    content:
      'NatiVox AI voice agents handle routine inbound and outbound enquiries, qualification, and appointment workflows with telephony connections, CRM context, and human transfer around a testable pilot.',
  },
  {
    path: '/products/cloud-telephony',
    title: 'Cloud Telephony Platform',
    section: 'Products',
    content:
      'Business call routing, IVR, call tracking, recording, and CRM integration so every inbound and outbound phone conversation is logged to the right customer record.',
  },
  {
    path: '/products/rcs-messaging',
    title: 'RCS Messaging Platform',
    section: 'Products',
    content:
      'Branded Rich Communication Services (RCS) interactive messaging with rich cards, quick replies, and verified sender branding for opted-in customer updates.',
  },
  {
    path: '/products/ai-agents',
    title: 'AI Agents & Automation',
    section: 'Products',
    content:
      'Supervised AI workflow agents with defined tool permissions, human-in-the-loop review checkpoints, and auditability for enquiry triage, qualification, and internal operations.',
  },
  {
    path: '/solutions',
    title: 'Solutions — GrowthOS, BusinessOS, AgenticOS',
    section: 'Solutions',
    content:
      'Natton Digital packages connected scopes into four solutions: GrowthOS (digital marketing & discovery), BusinessOS (CRM & customer operations automation), AgenticOS (supervised AI workflow orchestration), and AI Marketing Platform.',
  },
  {
    path: '/solutions/growth-os',
    title: 'GrowthOS — Digital Marketing Solutions',
    section: 'Solutions',
    content:
      'GrowthOS brings website development, SEO, content, paid campaigns, and lead capture into one coordinated marketing plan for startups, MSMEs, growing businesses, and new business units.',
  },
  {
    path: '/solutions/business-os',
    title: 'BusinessOS — Customer Operations Automation',
    section: 'Solutions',
    content:
      'BusinessOS connects CRM, WhatsApp/email/call conversations, routing, response ownership, and follow-up reminders for growing teams and enterprise departments.',
  },
  {
    path: '/solutions/agentic-os',
    title: 'AgenticOS — Supervised AI Workflow Orchestration',
    section: 'Solutions',
    content:
      'AgenticOS coordinates approved tools and supervised AI workflow stages around bounded business tasks with clear permissions, evaluation, human handover, and a practical rollout plan.',
  },
  {
    path: '/solutions/ai-marketing-platform',
    title: 'AI Marketing Platforms',
    section: 'Solutions',
    content:
      'Integrated AI marketing stack combining campaign intelligence, search/AEO optimisation, conversion tracking, and automated lead routing.',
  },
  {
    path: '/industries',
    title: 'Industries We Serve',
    section: 'Industries',
    content:
      'We connect websites, marketing, CRM, and follow-up around buyer journeys in Healthcare, Education & EdTech, Real Estate, Manufacturing, Retail & E-commerce, and Professional Services.',
  },
  {
    path: '/industries/healthcare',
    title: 'Healthcare Marketing & Patient Enquiries',
    section: 'Industries',
    content:
      'Helps clinics, hospitals, and healthcare providers present accurate service information, improve local search visibility, and handle patient appointment enquiries reliably.',
  },
  {
    path: '/industries/education',
    title: 'Education & EdTech Marketing',
    section: 'Industries',
    content:
      'Learner, programme, and admissions-cycle marketing, enquiry routing, and counsellor follow-up workflows for schools, colleges, coaching institutes, and EdTech teams.',
  },
  {
    path: '/industries/real-estate',
    title: 'Real Estate Marketing & Site Visit Follow-Up',
    section: 'Industries',
    content:
      'Property discovery websites, search & Meta lead generation, WhatsApp/CRM qualification, and site-visit booking workflows for developers and brokers.',
  },
  {
    path: '/industries/manufacturing',
    title: 'Manufacturing & B2B Industrial Growth',
    section: 'Industries',
    content:
      'Technical product catalogue websites, B2B SEO, quotation enquiry routing, and dealer/distributor CRM follow-up for manufacturers.',
  },
  {
    path: '/industries/retail-ecommerce',
    title: 'Retail & E-commerce Growth',
    section: 'Industries',
    content:
      'Online storefronts, local store discovery, paid social/search campaigns, WhatsApp order updates, and retention workflows for retail and D2C brands.',
  },
  {
    path: '/industries/professional-services',
    title: 'Professional Services Marketing',
    section: 'Industries',
    content:
      'Authority websites, SEO/AEO content, consultation booking, and client onboarding workflows for B2B consultancies, legal, financial, and agency firms.',
  },
  {
    path: '/resources',
    title: 'Resources Hub',
    section: 'Resources',
    content:
      'The Resources hub brings together Free Growth Tools, ROI & Automation Calculators, the AI Readiness Assessment, practical AI prompt templates, and live articles from The Natton Journal (Blog).',
  },
  {
    path: '/free-tools',
    title: 'Free Growth Tools',
    section: 'Resources & Tools',
    content:
      'Free public diagnostic tools and calculators with downloadable PDF summaries: Website Grader (live performance, SEO, accessibility & best practices audit), SEO + AEO Audit (full-website HTML & structured data audit), AI Readiness Assessment, CRM Maturity Score, Marketing Budget Calculator, Lead Value Calculator, WhatsApp Automation ROI, AI Agent Cost Calculator, and Business ROI Calculators.',
  },
  {
    path: '/ai-readiness-assessment',
    title: 'AI Readiness Assessment',
    section: 'Resources & Tools',
    content:
      'A six-stage self-reported assessment reviewing your data, processes, people, governance, and practical AI opportunities to recommend a sensible first AI pilot.',
  },
  {
    path: '/roi-calculator',
    title: 'ROI & Automation Calculators',
    section: 'Resources & Tools',
    content:
      'Eight transparent calculators using your own business assumptions to estimate marketing ROI, WhatsApp automation savings, AI agent costs, CRM impact, and lead value.',
  },
  {
    path: '/blog',
    title: 'The Natton Journal (Blog)',
    section: 'Resources & Blog',
    content:
      'Practical perspectives and guides published by Natton Digital on AI workflows, CRM follow-up, SEO/AEO/GEO search visibility, and digital marketing measurement.',
  },
  {
    path: '/compare',
    title: 'Compare Solutions',
    section: 'Resources',
    content:
      'Side-by-side comparison helping businesses choose between focused marketing work (GrowthOS), connected CRM & customer operations (BusinessOS), and supervised AI workflows (AgenticOS).',
  },
  {
    path: '/privacy-policy',
    title: 'Privacy Policy',
    section: 'Legal',
    content:
      'Natton Digital uses enquiry and consultation details only to understand and respond to your request, coordinate agreed project work, and respect your communication consent preferences. Questions about data can be sent to info@nattondigital.com.',
  },
  {
    path: '/terms-of-platform',
    title: 'Terms of Platform',
    section: 'Legal',
    content:
      'Platform usage guidelines for Natton Digital website pages, free diagnostic tools, and calculators. Tool results are informational decision aids based on observed HTML or user-entered assumptions.',
  },
];

function stripMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`~-]+/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const CORE_PATHS = new Set([
  '/',
  '/about',
  '/contact',
  '/services',
  '/products',
  '/solutions',
  '/industries',
  '/free-tools',
  '/resources',
  '/blog',
]);

function tokenizeQuery(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s/-]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

export function buildCompactContextBlock(entries: SiteKnowledgeEntry[], queryText?: string, currentPage?: string): string {
  const cleanQuery = (queryText || '').trim();
  if (!cleanQuery || entries.length <= 18) {
    return entries.map((e) => `[${e.section}] (${e.path}) ${e.title}: ${e.content}`).join('\n');
  }

  const tokens = tokenizeQuery(cleanQuery);
  const pageClean = (currentPage || '').trim().toLowerCase();

  const scored = entries.map((entry, idx) => {
    const isCore = CORE_PATHS.has(entry.path);
    const haystack = `${entry.title} ${entry.section} ${entry.path} ${entry.content}`.toLowerCase();
    let score = isCore ? 5 : 0;
    if (pageClean && pageClean !== '/' && entry.path.toLowerCase() === pageClean) {
      score += 12;
    }
    for (const tok of tokens) {
      if (entry.title.toLowerCase().includes(tok) || entry.path.toLowerCase().includes(tok)) {
        score += 6;
      } else if (haystack.includes(tok)) {
        score += 2;
      }
    }
    return { entry, score, isCore, idx };
  });

  const selected = new Set<number>();
  // Always keep core overview entries so general questions always have full company context
  for (const item of scored) {
    if (item.isCore) selected.add(item.idx);
  }
  // Add top 12 highest-scoring additional entries (specific services, products, blog posts, etc.)
  scored
    .filter((item) => !item.isCore)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .slice(0, 12)
    .forEach((item) => selected.add(item.idx));

  return entries
    .filter((_, idx) => selected.has(idx))
    .map((e) => `[${e.section}] (${e.path}) ${e.title}: ${e.content}`)
    .join('\n');
}

export function getLiveSiteKnowledge(queryText?: string, currentPage?: string): {
  entries: SiteKnowledgeEntry[];
  allowedSources: Map<string, string>;
  contextBlock: string;
} {
  const entries: SiteKnowledgeEntry[] = [...STATIC_SITE_ENTRIES];

  // 1. Live enabled Free Growth Tools from SQLite
  try {
    const tools = listGrowthTools(false);
    if (tools.length > 0) {
      const toolSummary = tools
        .map((t) => `${t.title}: ${t.description}`)
        .join(' | ');
      entries.push({
        path: '/free-tools',
        title: 'Free Growth Tools Catalog',
        section: 'Live Free Growth Tools',
        content: `Currently enabled free tools on this website (${tools.length} tools): ${toolSummary}`,
      });
    }
  } catch {
    // Ignore DB read issues if uninitialized
  }

  // 2. Live published Blog articles from SQLite (reflects Admin additions, edits, and permanent deletions in real time)
  try {
    const blogRows = db
      .prepare(
        `SELECT id, slug, title, body_json, updated_at
         FROM records
         WHERE module = 'blog' AND status = 'published' AND deleted_at IS NULL
         ORDER BY updated_at DESC
         LIMIT 25`,
      )
      .all() as Array<Pick<RecordRow, 'id' | 'slug' | 'title' | 'body_json' | 'updated_at'>>;

    for (const row of blogRows) {
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(row.body_json || '{}');
      } catch {
        parsed = {};
      }
      const summary = String(parsed.summary || '').trim();
      const bodyText = stripMarkdown(String(parsed.body || '')).slice(0, 450);
      const category = String(parsed.category || 'Insights').trim();
      const author = String(parsed.author || 'Natton Digital').trim();
      const articlePath = `/blog?article=${encodeURIComponent(row.slug || row.id)}`;
      entries.push({
        path: articlePath,
        title: `Blog: ${row.title}`,
        section: 'Live Published Blog Articles',
        content: `Title: ${row.title}. Category: ${category}. Author: ${author}. Summary: ${summary}. Excerpt: ${bodyText}`,
      });
    }
  } catch {
    // Ignore DB read issues
  }

  // 3. Any additional published CMS pages/services added in Admin
  try {
    const cmsRows = db
      .prepare(
        `SELECT id, module, slug, title, body_json
         FROM records
         WHERE module IN ('pages', 'services', 'case-studies') AND status = 'published' AND deleted_at IS NULL
         ORDER BY updated_at DESC
         LIMIT 20`,
      )
      .all() as Array<Pick<RecordRow, 'id' | 'module' | 'slug' | 'title' | 'body_json'>>;

    for (const row of cmsRows) {
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(row.body_json || '{}');
      } catch {
        parsed = {};
      }
      const snippet = stripMarkdown(
        String(parsed.summary || parsed.description || parsed.body || ''),
      ).slice(0, 400);
      if (!snippet) continue;
      const basePath =
        row.module === 'services'
          ? `/services/${row.slug || row.id}`
          : row.module === 'pages'
            ? `/${row.slug || ''}`.replace(/\/+/g, '/')
            : '/resources';
      entries.push({
        path: basePath,
        title: row.title,
        section: `Published ${row.module}`,
        content: snippet,
      });
    }
  } catch {
    // Ignore DB read issues
  }

  const allowedSources = new Map<string, string>();
  for (const e of entries) {
    if (!allowedSources.has(e.path)) {
      allowedSources.set(e.path, e.title);
    }
  }

  const contextBlock = buildCompactContextBlock(entries, queryText, currentPage);

  return { entries, allowedSources, contextBlock };
}
