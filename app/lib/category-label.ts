import { categoryLabels, type Category } from "./analysis-contract";

export function labelCategory(value?: string | null) {
  return value ? categoryLabels[value.toLowerCase() as Category] ?? value : categoryLabels.unclassified;
}
