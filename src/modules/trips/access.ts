import type { AppRole } from '@/modules/employees/queries';

interface Viewer {
  id: string;
  roles: AppRole[];
}

interface TripPeople {
  isAuthor: boolean;
  participants: { employeeId: string | null }[];
}

/**
 * Кто может открыть карточку поездки (Э3): автор, участники, АХО, рецепция и
 * финотдел. Рецепция открывает её со своего экрана и из календаря — там она
 * выдаёт и принимает ключи. Финотдел — по «Открыть» на экране «Документы»:
 * договор, цель и участники нужны для командировочных (решение 22.12).
 * Менять заявку ни рецепция, ни финотдел не могут — это `requireTripChanger`.
 */
export function canViewTrip(viewer: Viewer, trip: TripPeople): boolean {
  return (
    trip.isAuthor ||
    viewer.roles.includes('aho') ||
    viewer.roles.includes('reception') ||
    viewer.roles.includes('finance') ||
    trip.participants.some((person) => person.employeeId === viewer.id)
  );
}
