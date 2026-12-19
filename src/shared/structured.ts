export interface StructuredEntity {
  id?: string;
  types: string[];
  name?: string;
  references: string[];
}

export interface StructuredEvidence {
  jsonLd: { blocks: number; parsed: number; invalid: number[]; unexpected: number[] };
  microdata: string[];
  rdfa: string[];
  entities: StructuredEntity[];
  limited: boolean;
  referencedIds?: string[];
}
