// Response shapes shared by the worker's routes and the SPA (frontend/src/lib/
// api.ts). Types only: the SPA typechecks this file with DOM types, so don't
// import anything that needs Hono or the Workers types.

export type ModerationAction = "disabled" | "suspended" | "re_enabled";

export type AccountStatus = "active" | "disabled" | "suspended";

export interface AdminUser {
  id: string;
  email: string;
  name: string;
  created_at: string;
  moderation: number;
  email_verified: number;
  // Set while a deletion of the person's Annex data is scheduled (unix
  // seconds it runs after); they're blocked from Annex from scheduling on.
  // deletion_error = the last failed attempt.
  deletion_execute_after?: number | null;
  deletion_requested_by_email?: string | null;
  deletion_error?: string | null;
  // Set once the cron has begun executing it; from then on it can only be
  // finished (retried), not cancelled.
  deletion_started_at?: number | null;
  // Set once the Annex data is gone. The person stays blocked until their
  // account is deleted on auth.cubityfir.st.
  deletion_completed_at?: number | null;
  // Opt-in `/@handle` profile link, null when the user has it off.
  handle?: string | null;
  latest_moderation_action: ModerationAction | null;
  latest_moderation_reason: string | null;
  latest_moderation_created_at: string | null;
}

export interface ModerationEvent {
  action: ModerationAction;
  moderation_value: number;
  reason: string | null;
  created_at: string;
  actor_user_id: string | null;
  actor_email: string | null;
}

export interface BillingDetails {
  resolved_plan: "free" | "ink";
  via: "free" | "paid" | "granted";
  status: string | null;
  started_at: number | null;
  cancel_at: number | null;
  granted: {
    plan: string;
    expires_at: number | null;
    reason: string | null;
  } | null;
  stripe: {
    customer_id: string | null;
    subscription_id: string | null;
  };
}

export interface AdminUserDetails {
  profile: {
    id: string;
    email: string;
    display_name: string;
    account_created_at: string;
    account_status: AccountStatus;
    account_suspended_until?: number;
    email_verified: boolean;
    badges: number;
    handle: string | null;
    handle_locked: boolean;
  };
  moderation: {
    current_status: AccountStatus;
    current_moderation_value: number;
    current_reason: string | null;
    history: ModerationEvent[];
  };
  // Sign-in methods, sessions, moderation and the admin role live on the
  // identity service (auth.cubityfir.st); manage_url opens this user there.
  identity: {
    manage_url: string;
    // False when the identity service was unreachable and the standing shown
    // is the users mirror's last known value.
    live: boolean;
    is_admin: boolean;
  };
  projects: {
    owned_projects: Array<{ id: string; name: string; created_at: string }>;
    project_memberships: Array<{ project_id: string; project_name: string; role: string; joined_at: string }>;
  };
  billing: BillingDetails;
}

export interface DeletePreviewSite {
  id: string;
  name: string;
  docs: number;
  // Members other than the owner (accepted + pending) - people who lose
  // access if the site is deleted.
  other_members: number;
  published: boolean;
}

export interface DeletePreviewOrg {
  id: string;
  name: string;
  // Sites attached to the org. Deleting an org DETACHES them (they survive);
  // members lose the org's trickle-down access.
  sites: number;
  other_members: number;
}

export interface DeletePreviewUser {
  id: string;
  email: string;
  name: string;
  // Non-null => the account can't be scheduled for deletion.
  blocked: "self" | "admin" | "scheduled" | null;
  owned_sites: DeletePreviewSite[];
  owned_orgs: DeletePreviewOrg[];
  has_stripe_customer: boolean;
  has_subscription: boolean;
}

export interface AdminProjectDetails {
  profile: {
    id: string;
    name: string;
    description: string | null;
    created_at: string;
    published: boolean;
    published_at: string | null;
    changelog_mode: string;
    home_doc_id: string | null;
    owner: { id: string; name: string | null; email: string | null } | null;
  };
  branding: {
    vanity_slug: string | null;
    logo_square_updated_at: string | null;
    logo_wide_updated_at: string | null;
    custom_domain: { hostname: string; status: string | null } | null;
  };
  organization: { id: string; name: string } | null;
  settings: {
    features: number;
    ai_enabled: boolean;
    ai_summarization_type: string;
    graph_enabled: boolean;
    published_graph_enabled: boolean;
  };
  members: {
    accepted: number;
    pending: number;
    by_role: Array<{ role: string; count: number }>;
    list: Array<{
      id: string;
      user_id: string;
      name: string;
      email: string;
      role: string;
      accepted: boolean;
      created_at: string;
    }>;
  };
  content: {
    docs: { total: number; published: number; drafts: number; with_ai_summary: number };
    folders: number;
    files: { count: number; total_bytes: number };
  };
}
