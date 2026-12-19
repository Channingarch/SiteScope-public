import type { SitemapDocument } from '../shared/indexability.ts';
import type { CrawledPage, CrawlOptions } from '../shared/crawl.ts';

export interface QueueEntry { url: string; depth: number }

export interface CrawlCheckpoint {
  id: string;
  startedAt: string;
  url: string;
  finalUrl: string;
  projectId: string | null;
  options: CrawlOptions;
  queue: QueueEntry[];
  pages: CrawledPage[];
  seen: string[];
  requested: string[];
  depthExcluded: string[];
  frontierExcluded: string[];
  queryExcluded?: string[];
  elapsedMs: number;
  analysed: number;
  inventory?: { documents: SitemapDocument[]; locations: string[]; limited: boolean };
  urlLimited: boolean;
  throttled: boolean;
}
