-- Contacts belong to individual accounts and never create a couple membership.
CREATE TABLE public.contact_cards (
  user_id uuid PRIMARY KEY REFERENCES public.users ON DELETE CASCADE,
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 48),
  avatar text NOT NULL CHECK(char_length(avatar) BETWEEN 1 AND 8),
  handle text UNIQUE CHECK(handle ~ '^[a-z0-9_]{3,24}$'),
  inbox text NOT NULL CHECK(inbox IN ('open','links','closed')),
  CHECK(inbox<>'open' OR handle IS NOT NULL)
);
CREATE TABLE public.contact_invitations (
  owner_id uuid PRIMARY KEY REFERENCES public.contact_cards(user_id) ON DELETE CASCADE,
  digest text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE public.contact_edges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender uuid NOT NULL REFERENCES public.contact_cards(user_id) ON DELETE CASCADE,
  recipient uuid NOT NULL REFERENCES public.contact_cards(user_id) ON DELETE CASCADE,
  state text NOT NULL CHECK(state IN ('pending','friend','declined')),
  expires_at timestamptz,
  CHECK(sender<>recipient),
  CHECK((state='friend') = (expires_at IS NULL))
);
CREATE UNIQUE INDEX contacts_one_direction ON public.contact_edges(least(sender,recipient),greatest(sender,recipient));
CREATE INDEX contacts_sent ON public.contact_edges(sender);
CREATE INDEX contacts_received ON public.contact_edges(recipient);

-- Both friends must opt in for this particular viewer. Leaving invalidates the consent.
CREATE TABLE public.contact_pair_shares (
  edge_id uuid NOT NULL REFERENCES public.contact_edges ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES public.contact_cards(user_id) ON DELETE CASCADE,
  viewer uuid NOT NULL REFERENCES public.contact_cards(user_id) ON DELETE CASCADE,
  membership_id uuid NOT NULL REFERENCES public.couple_members(membership_id) ON DELETE CASCADE,
  couple_id uuid NOT NULL,
  PRIMARY KEY(edge_id,owner_id),
  CHECK(owner_id<>viewer)
);
CREATE INDEX contact_share_viewer ON public.contact_pair_shares(viewer,couple_id);
CREATE INDEX contact_share_membership ON public.contact_pair_shares(membership_id);

CREATE TABLE public.contact_blocks (
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  blocker uuid NOT NULL REFERENCES public.users ON DELETE CASCADE,
  blocked uuid NOT NULL REFERENCES public.users ON DELETE CASCADE,
  name text NOT NULL, avatar text NOT NULL,
  PRIMARY KEY(blocker,blocked), CHECK(blocker<>blocked)
);
CREATE INDEX contact_blocked ON public.contact_blocks(blocked);
ALTER TABLE public.contact_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_blocks FORCE ROW LEVEL SECURITY;
CREATE POLICY contacts_block_read ON public.contact_blocks FOR SELECT USING
  (current_setting('app.user_id',true) IN (blocker::text,blocked::text));
CREATE POLICY contacts_block_add ON public.contact_blocks FOR INSERT WITH CHECK
  (blocker::text=current_setting('app.user_id',true));
CREATE POLICY contacts_block_remove ON public.contact_blocks FOR DELETE USING
  (blocker::text=current_setting('app.user_id',true));

ALTER TABLE public.contact_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_invitations FORCE ROW LEVEL SECURITY;
CREATE POLICY contacts_issued ON public.contact_invitations FOR ALL USING
  (owner_id::text=current_setting('app.user_id',true));
CREATE POLICY contacts_open ON public.contact_invitations FOR SELECT USING
  (digest=current_setting('app.contact_digest',true) AND expires_at>now() AND nullif(current_setting('app.user_id',true),'') IS NOT NULL);
CREATE POLICY contacts_redeem ON public.contact_invitations FOR DELETE USING
  (digest=current_setting('app.contact_digest',true) AND expires_at>now() AND nullif(current_setting('app.user_id',true),'') IS NOT NULL);

ALTER TABLE public.contact_edges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_edges FORCE ROW LEVEL SECURITY;
CREATE POLICY contacts_both ON public.contact_edges FOR SELECT USING
  (current_setting('app.user_id',true) IN (sender::text,recipient::text));
CREATE POLICY contacts_request ON public.contact_edges FOR INSERT WITH CHECK
  (current_setting('app.user_id',true)=sender::text AND state='pending');
CREATE POLICY contacts_answer ON public.contact_edges FOR UPDATE USING
  (current_setting('app.user_id',true)=recipient::text AND state='pending')
  WITH CHECK (current_setting('app.user_id',true)=recipient::text AND state IN ('friend','declined'));
CREATE POLICY contacts_end ON public.contact_edges FOR DELETE USING
  (current_setting('app.user_id',true) IN (sender::text,recipient::text));

ALTER TABLE public.contact_pair_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_pair_shares FORCE ROW LEVEL SECURITY;
CREATE POLICY contacts_show ON public.contact_pair_shares FOR SELECT USING
  (current_setting('app.user_id',true) IN (owner_id::text,viewer::text));
CREATE POLICY contacts_consent ON public.contact_pair_shares FOR INSERT WITH CHECK (
  owner_id::text=current_setting('app.user_id',true) AND couple_id::text=current_setting('app.couple_id',true)
  AND EXISTS (SELECT 1 FROM public.couple_members m WHERE m.membership_id=contact_pair_shares.membership_id
    AND m.user_id=owner_id AND m.couple_id=contact_pair_shares.couple_id)
  AND EXISTS (SELECT 1 FROM public.contact_edges e WHERE e.id=edge_id AND e.state='friend'
    AND owner_id IN (e.sender,e.recipient) AND viewer IN (e.sender,e.recipient)));
CREATE POLICY contacts_hide ON public.contact_pair_shares FOR DELETE USING
  (owner_id::text=current_setting('app.user_id',true));

ALTER TABLE public.contact_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_cards FORCE ROW LEVEL SECURITY;
CREATE POLICY contacts_self ON public.contact_cards FOR ALL USING (user_id::text=current_setting('app.user_id',true));
CREATE POLICY contacts_visible ON public.contact_cards FOR SELECT USING (
  nullif(current_setting('app.user_id',true),'') IS NOT NULL AND
  NOT EXISTS (SELECT 1 FROM public.contact_blocks b WHERE contact_cards.user_id IN (b.blocker,b.blocked))
  AND NOT EXISTS (SELECT 1 FROM public.partner_blocks b WHERE contact_cards.user_id IN (b.blocker,b.blocked))
  AND (
    (inbox='open' AND handle=current_setting('app.contact_handle',true))
    OR (inbox<>'closed' AND EXISTS (SELECT 1 FROM public.contact_invitations i
      WHERE i.owner_id=contact_cards.user_id AND i.digest=current_setting('app.contact_digest',true) AND i.expires_at>now()))
    OR EXISTS (SELECT 1 FROM public.contact_edges e WHERE contact_cards.user_id IN (e.sender,e.recipient)
      AND (e.state='friend' OR (e.state='pending' AND e.expires_at>now())))
  )
);
REVOKE ALL ON public.contact_cards, public.contact_edges, public.contact_pair_shares,
  public.contact_invitations, public.contact_blocks FROM PUBLIC;

ALTER TABLE public.safety_reports DROP CONSTRAINT safety_reports_kind_check;
ALTER TABLE public.safety_reports ADD CONSTRAINT safety_reports_kind_check CHECK(kind IN ('message','photo','contact'));
