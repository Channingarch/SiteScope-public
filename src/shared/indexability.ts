export interface TechnicalIndexability {
  state: 'Potentially indexable' | 'Noindex observed' | 'Canonical points elsewhere' | 'HTTP error' | 'Not assessed' | 'Review signals';
  evidence: string[];
  canonical?: string;
}

export interface SitemapDocument {
  url: string;
  status: number | null;
  kind?: 'urlset' | 'sitemapindex';
  entries: number;
  invalid: number;
  note?: string;
}

export interface SitemapEvidence {
  documents: SitemapDocument[];
  discovered: number;
  matched: number;
  unverified: string[];
  limited: boolean;
  sitemapOnly?: string[];
  listedUrls?: string[];
  independentlyAudited?: number;
}
