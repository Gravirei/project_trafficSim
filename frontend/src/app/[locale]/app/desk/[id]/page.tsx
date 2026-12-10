import { redirect } from 'next/navigation';

/**
 * The desk now lives inside the console sections, URL-driven. This route only
 * exists so links handed out before that change still land on the right
 * junction.
 */
export default async function DeskRedirect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/app/map?junction=${encodeURIComponent(id)}`);
}
