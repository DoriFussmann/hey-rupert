import "server-only";
import type { User } from "@supabase/supabase-js";
import type { createServiceClient } from "@/lib/supabase/admin";

type ServiceClient = ReturnType<typeof createServiceClient>;

function userHasEmail(user: User, email: string) {
  if (user.email?.trim().toLowerCase() === email) return true;

  return (user.identities ?? []).some((identity) => {
    const identityEmail = identity.identity_data?.email;
    return (
      typeof identityEmail === "string" &&
      identityEmail.trim().toLowerCase() === email
    );
  });
}

/** The login with this email, whoever it belongs to. */
export async function findAuthUserByEmail(supabase: ServiceClient, email: string) {
  const perPage = 1000;
  const maxPages = 10;

  for (let page = 1; page <= maxPages; page += 1) {
    const { data, error } = await supabase.auth.admin.listUsers({
      page,
      perPage,
    });

    if (error) {
      return { user: null as User | null, error: error.message };
    }

    const match = data.users.find((user) => userHasEmail(user, email));
    if (match) return { user: match, error: null };
    if (data.users.length < perPage) return { user: null, error: null };
  }

  return {
    user: null as User | null,
    error: "Unable to look up the existing user by email.",
  };
}
