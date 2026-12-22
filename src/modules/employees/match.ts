import type { EmployeeOption } from './queries';

/** Без регистра и без различия «ё» и «е»: «Семёнов» ищут как «семенов». */
function normalize(text: string): string {
  return text.toLowerCase().replaceAll('ё', 'е');
}

/**
 * Совпадения по имени: каждое слово запроса — часть имени, в любом порядке,
 * чтобы находились и «Иванова Мария», и «мария ив». Сначала те, у кого с
 * запроса начинается имя.
 */
export function matchEmployees(
  items: EmployeeOption[],
  query: string,
  limit = 10,
): EmployeeOption[] {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return [];
  }

  const first = words[0];
  const found = items.filter((person) => {
    const name = normalize(person.displayName);
    return words.every((word) => name.includes(word));
  });

  const starts = found.filter((person) => normalize(person.displayName).startsWith(first));
  const rest = found.filter((person) => !normalize(person.displayName).startsWith(first));

  return [...starts, ...rest].slice(0, limit);
}
