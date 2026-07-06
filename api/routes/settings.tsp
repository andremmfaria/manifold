using Http;
using Rest;

namespace Manifold;

model CreateUserInviteRequest {
  email: string;
}

model UpdateUserRequest {
  is_admin?: boolean;
  is_active?: boolean;
}

model SecurityPolicy {
  session_idle_timeout_minutes: int32;
  password_policy: PasswordPolicy;
}

model ProviderConfigStatus {
  provider: ProviderId;
  configured: boolean;
}

model UpdateProviderCredentialsRequest {
  provider: ProviderId;
  client_id?: string;
  client_secret?: string;
}

model UpdateInstanceSettingsRequest {
  instance_name?: string;
  session_idle_timeout_minutes?: int32;
  password_policy?: PasswordPolicy;
}

@route("/settings")
namespace Settings {
  @get
  @route("/users")
  op listUsers(): User[] | ForbiddenError;

  @post
  @route("/users")
  op inviteUser(@body body: CreateUserInviteRequest): Invite | ForbiddenError;

  @patch
  @route("/users/{id}")
  op updateUser(@path id: string, @body body: UpdateUserRequest): User | NotFoundError | ForbiddenError;

  /** Server-side "cannot remove last Admin" guard applies (Milestone 6). */
  @delete
  @route("/users/{id}")
  op deactivateUser(@path id: string): {
    @statusCode statusCode: 204;
  } | NotFoundError | ForbiddenError | ConflictError;

  @get
  @route("/security-policy")
  op getSecurityPolicy(): SecurityPolicy | ForbiddenError;

  @patch
  @route("/security-policy")
  op updateSecurityPolicy(@body body: SecurityPolicy): SecurityPolicy | ForbiddenError;

  /** Never exposes ciphertext/secret material — only configured status per provider. */
  @get
  @route("/providers")
  op listProviders(): ProviderConfigStatus[] | ForbiddenError;

  @patch
  @route("/providers")
  op updateProvider(
    @body body: UpdateProviderCredentialsRequest,
  ): ProviderConfigStatus | ForbiddenError;

  /** GET is also used, unauthenticated, by the login screen (public projection). */
  @get
  @route("/instance")
  op getInstance(): InstanceSettingsPublic;

  @patch
  @route("/instance")
  op updateInstance(
    @body body: UpdateInstanceSettingsRequest,
  ): InstanceSettingsAdmin | ForbiddenError;
}
