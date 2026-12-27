export interface SearchSuggestion {
  value: string;
  label: string;
  detail?: string;
}

export function connectSuggestions(
  input: HTMLInputElement,
  list: HTMLUListElement,
  onChoose: (value: string) => void,
): {
  replaceOptions(options: readonly SearchSuggestion[]): void;
  dismiss(): void;
  dispose(): void;
};
