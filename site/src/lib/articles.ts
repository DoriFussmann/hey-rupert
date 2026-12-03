import { getCollection } from "astro:content";

function asDate(value: Date | string): Date {
  if (value instanceof Date) return value;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Date(`${value}T00:00:00.000Z`);
  return new Date(value);
}

export async function getPublishedArticles() {
  const articles = await getCollection("articles");
  return articles
    .filter((article) => !article.data.draft)
    .map((article) => ({
      ...article,
      data: {
        ...article.data,
        date: asDate(article.data.date),
        updatedDate: article.data.updatedDate ? asDate(article.data.updatedDate) : undefined,
      },
    }))
    .sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf());
}

/** A letter is an article whose category is "Letters" (or "Letter"), compared case-insensitively. */
export function isLetter(entry: { data: { category?: string | null } }): boolean {
  const category = entry.data.category;
  if (typeof category !== "string") return false;
  const value = category.trim().toLowerCase();
  return value === "letters" || value === "letter";
}

/** Published letters, newest first. */
export async function getPublishedLetters() {
  return (await getPublishedArticles()).filter(isLetter);
}

/** Published articles that are not letters, newest first. Use this for article browsing lists. */
export async function getPublishedNonLetterArticles() {
  return (await getPublishedArticles()).filter((article) => !isLetter(article));
}
