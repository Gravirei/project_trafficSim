import { UserModel, type Role } from '../../models/user.model';
import { controllableJunctionIds } from '../access';
import type { Viewer } from './canAct';

/** What the inbox needs to know about the account reading it. */
export async function viewerFor(user: { id: number; role: Role }): Promise<Viewer> {
  if (user.role === 'ADMIN') {
    return { id: user.id, role: 'ADMIN', junctionIds: null, permissions: [] };
  }
  const [junctionIds, permissions] = await Promise.all([
    controllableJunctionIds(user.id, user.role),
    UserModel.permissions(user.id),
  ]);
  return { id: user.id, role: user.role, junctionIds, permissions };
}
