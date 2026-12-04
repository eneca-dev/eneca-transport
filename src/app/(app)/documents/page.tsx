import { DocumentsScreen } from '@/modules/documents/DocumentsScreen';

/** Э5 «Очередь документов». Доступ проверяется на сервере в действиях модуля. */
export default async function DocumentsPage({ searchParams }: PageProps<'/documents'>) {
  const { trip } = await searchParams;
  const requestedTrip = typeof trip === 'string' && /^\d+$/.test(trip) ? Number(trip) : null;
  return <DocumentsScreen requestedTrip={requestedTrip} />;
}
