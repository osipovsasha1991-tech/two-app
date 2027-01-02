-- Guests are addressed individually. A contact edge (or current partner membership)
-- is the lifetime of each guest pass. Removing it cascades to guest contributions.
CREATE TABLE circle_rooms (
  id uuid PRIMARY KEY, host uuid NOT NULL REFERENCES contact_cards(user_id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('event','poll','direct','group','album','trip','list','gifts','cost')),
  organizer text NOT NULL, title text NOT NULL, place text NOT NULL DEFAULT '', dates text[] NOT NULL DEFAULT '{}',
  version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(),
  wrapped bytea NOT NULL, kek_version integer NOT NULL,
  direct_edge uuid UNIQUE REFERENCES contact_edges ON DELETE CASCADE,
  future_album uuid REFERENCES couple_albums ON DELETE SET NULL,
  additions boolean NOT NULL DEFAULT false, UNIQUE(id,host)
);
CREATE INDEX circle_host ON circle_rooms(host);
CREATE INDEX circle_future ON circle_rooms(future_album) WHERE future_album IS NOT NULL;

CREATE TABLE circle_seats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), room uuid NOT NULL,
  host uuid NOT NULL, member uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  edge uuid REFERENCES contact_edges ON DELETE CASCADE,
  partner uuid REFERENCES couple_members(membership_id) ON DELETE CASCADE,
  own_membership uuid REFERENCES couple_members(membership_id) ON DELETE CASCADE,
  label text NOT NULL, answer text NOT NULL CHECK(answer IN ('waiting','yes','maybe','no')),
  votes text[] NOT NULL DEFAULT '{}', joined timestamptz, seen timestamptz,
  FOREIGN KEY(room,host) REFERENCES circle_rooms(id,host) ON DELETE CASCADE,
  UNIQUE(room,member), UNIQUE(room,id),
  CHECK((member=host AND edge IS NULL AND partner IS NULL)
    OR (member<>host AND ((edge IS NOT NULL AND partner IS NULL) OR (edge IS NULL AND partner IS NOT NULL AND own_membership IS NOT NULL))))
);
CREATE INDEX circle_member ON circle_seats(member);
CREATE INDEX circle_edge ON circle_seats(edge);
-- Only public aliases of people who agreed to participate. No account IDs or votes.
CREATE TABLE circle_people (
  room uuid NOT NULL, seat uuid PRIMARY KEY, label text NOT NULL, chatting boolean NOT NULL,
  FOREIGN KEY(room,seat) REFERENCES circle_seats(room,id) ON DELETE CASCADE
);
CREATE TABLE circle_notes (
  id uuid PRIMARY KEY, room uuid NOT NULL, author uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('message','item','route','booking','gift','expense')),
  body bytea NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY(room,author) REFERENCES circle_seats(room,id) ON DELETE CASCADE,
  UNIQUE(room,id)
);
CREATE INDEX circle_timeline ON circle_notes(room,created_at);
CREATE TABLE circle_marks (
  room uuid NOT NULL, note uuid NOT NULL, seat uuid NOT NULL, gift boolean NOT NULL,
  PRIMARY KEY(note,seat),
  FOREIGN KEY(room,note) REFERENCES circle_notes(room,id) ON DELETE CASCADE,
  FOREIGN KEY(room,seat) REFERENCES circle_seats(room,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX circle_one_claim ON circle_marks(note) WHERE NOT gift;
CREATE TABLE circle_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), room uuid NOT NULL, author uuid NOT NULL,
  membership uuid NOT NULL REFERENCES couple_members(membership_id) ON DELETE CASCADE,
  source uuid NOT NULL, album uuid, photo uuid NOT NULL, object_key text NOT NULL, thumb text,
  FOREIGN KEY(room,author) REFERENCES circle_seats(room,id) ON DELETE CASCADE,
  FOREIGN KEY(source,photo) REFERENCES couple_photos(couple_id,id) ON DELETE CASCADE,
  FOREIGN KEY(source,album,photo) REFERENCES couple_album_photos(couple_id,album_id,photo_id) ON DELETE CASCADE,
  UNIQUE(room,photo)
);
CREATE INDEX circle_source ON circle_media(source,photo);
CREATE TABLE circle_receipts (
  actor uuid NOT NULL REFERENCES users ON DELETE CASCADE, request uuid NOT NULL,
  room uuid NOT NULL, PRIMARY KEY(actor,request)
);

ALTER TABLE circle_seats ENABLE ROW LEVEL SECURITY;
ALTER TABLE circle_seats FORCE ROW LEVEL SECURITY;
CREATE POLICY circles_seat ON circle_seats FOR ALL USING
  (current_setting('app.user_id',true) IN (host::text,member::text))
  WITH CHECK(current_setting('app.user_id',true) IN (host::text,member::text));
CREATE POLICY circles_approved ON circle_seats AS RESTRICTIVE FOR INSERT WITH CHECK(
  host::text=current_setting('app.user_id',true) AND (
    member=host OR EXISTS (SELECT FROM contact_edges e WHERE e.id=edge AND e.state='friend'
      AND member IN (sender,recipient) AND host IN (sender,recipient))
    OR EXISTS (SELECT FROM couple_members a JOIN couple_members b USING(couple_id)
      WHERE a.membership_id=partner AND b.membership_id=own_membership AND a.user_id=member AND b.user_id=host)
  )
);
ALTER TABLE circle_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE circle_rooms FORCE ROW LEVEL SECURITY;
CREATE POLICY circles_owner ON circle_rooms FOR ALL USING(host::text=current_setting('app.user_id',true));
CREATE POLICY circles_invited ON circle_rooms FOR SELECT USING (EXISTS (
  SELECT FROM circle_seats s WHERE s.room=circle_rooms.id AND s.member::text=current_setting('app.user_id',true)));
ALTER TABLE circle_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE circle_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY circles_receipt ON circle_receipts FOR ALL USING(actor::text=current_setting('app.user_id',true));

ALTER TABLE circle_people ENABLE ROW LEVEL SECURITY;
ALTER TABLE circle_people FORCE ROW LEVEL SECURITY;
CREATE POLICY circles_participants ON circle_people FOR SELECT USING(EXISTS (
  SELECT FROM circle_seats s WHERE s.room=circle_people.room AND s.member::text=current_setting('app.user_id',true) AND s.answer='yes'));
CREATE POLICY circles_person ON circle_people FOR ALL USING(EXISTS (
  SELECT FROM circle_seats s WHERE s.id=circle_people.seat AND current_setting('app.user_id',true) IN (s.host::text,s.member::text)));
ALTER TABLE circle_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE circle_notes FORCE ROW LEVEL SECURITY;
CREATE POLICY circles_read ON circle_notes FOR SELECT USING(EXISTS (
  SELECT FROM circle_seats s WHERE s.room=circle_notes.room AND s.member::text=current_setting('app.user_id',true)
  AND s.answer='yes' AND (kind<>'message' OR circle_notes.created_at>=s.joined)));
CREATE POLICY circles_write ON circle_notes FOR INSERT WITH CHECK(EXISTS (
  SELECT FROM circle_seats s WHERE s.id=author AND s.member::text=current_setting('app.user_id',true)
  AND s.answer='yes' AND (kind<>'message' OR s.joined IS NOT NULL)));
CREATE POLICY circles_erase ON circle_notes FOR DELETE USING(EXISTS (
  SELECT FROM circle_seats s WHERE s.id=author AND s.member::text=current_setting('app.user_id',true)));
ALTER TABLE circle_marks ENABLE ROW LEVEL SECURITY;
ALTER TABLE circle_marks FORCE ROW LEVEL SECURITY;
CREATE POLICY circles_reservations ON circle_marks FOR SELECT USING(EXISTS (
  SELECT FROM circle_seats s WHERE s.room=circle_marks.room AND s.member::text=current_setting('app.user_id',true)
    AND s.answer='yes' AND (NOT gift OR s.member<>s.host)));
CREATE POLICY circles_reserve ON circle_marks FOR ALL USING(EXISTS (
  SELECT FROM circle_seats s WHERE s.id=circle_marks.seat AND s.member::text=current_setting('app.user_id',true)
    AND s.answer='yes' AND (NOT gift OR s.member<>s.host)));
ALTER TABLE circle_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE circle_media FORCE ROW LEVEL SECURITY;
CREATE POLICY circles_view ON circle_media FOR SELECT USING(EXISTS (
  SELECT FROM circle_seats s WHERE s.room=circle_media.room AND s.member::text=current_setting('app.user_id',true) AND s.answer='yes'));
CREATE POLICY circles_share ON circle_media FOR INSERT WITH CHECK(
  EXISTS (SELECT FROM circle_seats s WHERE s.id=author AND s.member::text=current_setting('app.user_id',true) AND s.answer='yes')
  AND EXISTS(SELECT FROM couple_photos p WHERE p.id=circle_media.photo AND p.owner_user_id::text=current_setting('app.user_id',true)
    AND p.object_key=circle_media.object_key AND p.thumbnail_key IS NOT DISTINCT FROM circle_media.thumb));
CREATE POLICY circles_unshare ON circle_media FOR DELETE USING(EXISTS (
  SELECT FROM circle_seats s WHERE s.id=author AND current_setting('app.user_id',true) IN (s.host::text,s.member::text)));

-- Only the consenting author's own new album entries are included. Existing
-- photo access policies are unchanged. Deleting a link or a photo invalidates it.
CREATE FUNCTION public.circle_album_added() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path=pg_catalog,public AS $$
BEGIN
  INSERT INTO circle_media(room,author,membership,source,album,photo,object_key,thumb)
  SELECT r.id,s.id,m.membership_id,p.couple_id,NEW.album_id,p.id,p.object_key,p.thumbnail_key
    FROM circle_rooms r JOIN circle_seats s ON s.room=r.id AND s.member=r.host
    JOIN couple_photos p ON p.id=NEW.photo_id AND p.couple_id=NEW.couple_id AND p.owner_user_id=r.host
    JOIN couple_members m ON m.user_id=r.host AND m.couple_id=p.couple_id
    WHERE r.future_album=NEW.album_id AND r.host::text=current_setting('app.user_id',true)
    ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER circle_album_entry AFTER INSERT ON couple_album_photos FOR EACH ROW EXECUTE FUNCTION public.circle_album_added();
REVOKE ALL ON circle_rooms,circle_seats,circle_notes,circle_receipts,circle_people,circle_media,circle_marks FROM PUBLIC;
