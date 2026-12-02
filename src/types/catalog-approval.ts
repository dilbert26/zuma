import type { CatalogSourceItem } from "../schemas/catalog-import.ts";

export interface CatalogReviewRow {
  sourceId: string;
  productId: string;
  revision: string;
  brand: CatalogSourceItem["brand"];
  code: string;
  name: string;
  category: string;
  status: string;
  specifications: CatalogSourceItem["specifications"];
  historicalPrices: CatalogSourceItem["prices"];
  pages: number[];
  photo: { id: string; url: string; sha256: string; width: number; height: number } | null;
  issues: string[];
  warnings: string[];
  approved: boolean;
  provisional?: boolean;
  commercialDefinitive?: boolean;
  taxonomyActive: boolean;
  proposedSku: string;
  proposedLabel: string;
}
export interface CatalogReviewResult {
  items: CatalogReviewRow[];
  total: number;
  page: number;
  hasMore: boolean;
  categories: string[];
  approvalEnabled: boolean;
  summary: {
    total: number;
    photographed: number;
    approved: number;
    issues: number;
    provisional?: number;
  };
}
