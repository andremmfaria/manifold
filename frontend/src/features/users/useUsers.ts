import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  listUsers,
  createUser,
  getUser,
  updateUser,
  deleteUser,
  listAccessGrants,
  createAccessGrant,
  deleteAccessGrant,
  lookupUserByUsername,
  getListUsersQueryKey,
  getGetUserQueryKey,
  getListAccessGrantsQueryKey,
} from '@/generated/users/users'
import type {
  UserCreateRequest,
  UserUpdateRequest,
  AccessGrantCreateRequest,
} from '@/generated/models'

export function useUsers() {
  return useQuery({
    queryKey: getListUsersQueryKey(),
    queryFn: async () => {
      const result = await listUsers()
      if (result.status !== 200) throw new Error('failed to list users')
      return result.data
    },
  })
}

export function useUser(userId: string) {
  return useQuery({
    queryKey: getGetUserQueryKey(userId),
    queryFn: async () => {
      const result = await getUser(userId)
      if (result.status !== 200) throw new Error('failed to load user')
      return result.data
    },
    enabled: !!userId,
  })
}

export function useCreateUser() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (data: UserCreateRequest) => {
      const result = await createUser(data)
      if (result.status !== 201) {
        const detail =
          result.status === 409
            ? 'Username already exists'
            : result.status === 422
              ? 'Invalid user data'
              : 'Failed to create user'
        throw new Error(detail)
      }
      return result.data
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: getListUsersQueryKey() }),
  })
}

export function useUpdateUser() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ userId, data }: { userId: string; data: UserUpdateRequest }) => {
      const result = await updateUser(userId, data)
      if (result.status !== 200) {
        const detail =
          result.status === 409
            ? 'Cannot deactivate the last active superadmin'
            : result.status === 422
              ? 'Invalid update'
              : 'Failed to update user'
        throw new Error(detail)
      }
      return result.data
    },
    onSuccess: (_, { userId }) => {
      qc.invalidateQueries({ queryKey: getListUsersQueryKey() })
      qc.invalidateQueries({ queryKey: getGetUserQueryKey(userId) })
    },
  })
}

export function useDeleteUser() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (userId: string) => {
      const result = await deleteUser(userId)
      if (result.status !== 204) {
        const detail =
          result.status === 409 ? 'Cannot delete the last active superadmin' : 'Failed to delete user'
        throw new Error(detail)
      }
      return result.data
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: getListUsersQueryKey() }),
  })
}

export function useLookupUserByUsername() {
  return useMutation({
    mutationFn: async (username: string) => {
      const result = await lookupUserByUsername({ username })
      if (result.status !== 200) {
        throw new Error(
          result.status === 404 ? 'No active user found with that username' : 'Lookup failed',
        )
      }
      return result.data
    },
  })
}

// Access grants (plan §8 Phase G task 4 fix, "grants UI re-point"): the real contract paths are
// user-scoped (`/users/{userId}/access-grants`) and a flat delete
// (`/users/access-grants/{grantId}`) — not the old hand-written `/users/me/access` shape.
export function useAccessGrants(ownerUserId: string) {
  return useQuery({
    queryKey: getListAccessGrantsQueryKey(ownerUserId),
    queryFn: async () => {
      const result = await listAccessGrants(ownerUserId)
      if (result.status !== 200) throw new Error('failed to list access grants')
      return result.data
    },
    enabled: !!ownerUserId,
  })
}

export function useCreateAccessGrant(ownerUserId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (data: AccessGrantCreateRequest) => {
      const result = await createAccessGrant(ownerUserId, data)
      if (result.status !== 201) {
        const detail =
          result.status === 422
            ? 'You cannot grant access to yourself'
            : result.status === 404
              ? 'No active user found with that username'
              : 'Failed to grant access'
        throw new Error(detail)
      }
      return result.data
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: getListAccessGrantsQueryKey(ownerUserId) }),
  })
}

export function useDeleteAccessGrant(ownerUserId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (grantId: string) => {
      const result = await deleteAccessGrant(grantId)
      if (result.status !== 204) throw new Error('failed to revoke access grant')
      return result.data
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: getListAccessGrantsQueryKey(ownerUserId) }),
  })
}
