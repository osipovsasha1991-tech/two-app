-- Run only against an empty, isolated Docker database with psql -v ON_ERROR_STOP=1.
BEGIN;
DO $test$ BEGIN
 IF current_database()<>'two_local_test' OR EXISTS(SELECT FROM users) THEN RAISE EXCEPTION 'Isolated database required'; END IF;
END $test$;
INSERT INTO users(email,password_hash) VALUES ('a@example.invalid','x') RETURNING id AS a \gset
INSERT INTO users(email,password_hash) VALUES ('b@example.invalid','x') RETURNING id AS b \gset
INSERT INTO couples DEFAULT VALUES RETURNING id AS s \gset
INSERT INTO couple_members(couple_id,user_id,role) VALUES (:'s',:'a','owner'),(:'s',:'b','member');
INSERT INTO couple_entries(couple_id,kind,title,created_by) VALUES (:'s','collection','erase',:'a'),(:'s','collection','retain',:'b');
INSERT INTO couple_photos(couple_id,object_key,content_type,byte_size,created_by) VALUES (:'s','couples/a.jpg','image/jpeg',1,:'a'),(:'s','couples/b.jpg','image/jpeg',1,:'b');
INSERT INTO vehicles(owner_user_id,couple_id,make,model) VALUES (:'a',:'s','test','car') RETURNING id AS v \gset
INSERT INTO vehicle_files(id,vehicle_id,kind,file_name,byte_size,uploaded_by) VALUES(gen_random_uuid(),:'v','document','b.pdf',1,:'b');
INSERT INTO couple_finance_expenses(couple_id,title,amount,paid_on,paid_by,currency,category,split_method,created_by) VALUES(:'s','test',10,current_date,:'a','RUB','test','payer',:'b') RETURNING id AS exp \gset
INSERT INTO couple_finance_expense_splits(couple_id,expense_id,user_id,amount) VALUES (:'s',:'exp',:'a',10);
INSERT INTO messaging.conversations(couple_id,first_user,second_user,first_join,second_join,last_seq,revision)
SELECT x.couple_id,x.user_id,y.user_id,x.membership_id,y.membership_id,2,2 FROM couple_members x JOIN couple_members y USING(couple_id) WHERE x.user_id<y.user_id RETURNING id AS chat \gset
INSERT INTO messaging.conversation_keys(conversation_id,kek_version,wrapped) VALUES(:'chat',1,gen_random_bytes(60));
INSERT INTO messaging.messages(id,conversation_id,sender_id,client_message_id,seq,sealed,changed)
VALUES(gen_random_uuid(),:'chat',:'a',gen_random_uuid(),1,gen_random_bytes(44),1),(gen_random_uuid(),:'chat',:'b',gen_random_uuid(),2,gen_random_bytes(44),2);
UPDATE messaging.messages SET deleted=true,changed=2 WHERE seq=1;
INSERT INTO messaging.files(conversation_id,sender_id,client_id,bytes,metadata) VALUES(:'chat',:'a',gen_random_uuid(),10,gen_random_bytes(32));
SET LOCAL ROLE two_test_runtime;
SET LOCAL app.user_id=:'a';
SET LOCAL app.couple_id=:'s';
SET LOCAL app.is_owner='1';
INSERT INTO account_deletion_requests(user_id) VALUES(:'a');
SET LOCAL app.confirmed_erasure=:'a';
DELETE FROM users WHERE id=:'a' RETURNING id;
RESET ROLE;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT deleted,length(sealed) FROM messaging.messages ORDER BY seq; SELECT state FROM messaging.files; SELECT title FROM couple_entries;
SELECT object_key FROM object_storage_deletions;
SELECT role FROM couple_members;
SELECT file_name FROM vehicle_files;
DO $test$ BEGIN
 IF (SELECT count(*) FROM users)<>1 OR (SELECT count(*) FROM couple_entries)<>1
 OR NOT EXISTS(SELECT FROM couple_entries WHERE title='retain')
 OR NOT EXISTS(SELECT FROM couple_members WHERE role='owner')
 OR NOT EXISTS(SELECT FROM object_storage_deletions WHERE object_key='couples/a.jpg')
 OR NOT EXISTS(SELECT FROM couple_photos WHERE object_key='couples/b.jpg')
 OR NOT EXISTS(SELECT FROM vehicle_files WHERE file_name='b.pdf')
 OR NOT EXISTS(SELECT FROM messaging.messages WHERE seq=1 AND deleted AND length(sealed)=32)
 OR NOT EXISTS(SELECT FROM messaging.messages WHERE seq=2 AND NOT deleted AND length(sealed)=44)
 OR NOT EXISTS(SELECT FROM messaging.files WHERE state='discard') THEN RAISE EXCEPTION 'Survivor check failed'; END IF;
END $test$;
SET LOCAL ROLE two_test_runtime;
SET LOCAL app.user_id=:'b';
INSERT INTO account_deletion_requests(user_id) VALUES(:'b');
SET LOCAL app.confirmed_erasure=:'b';
DELETE FROM users WHERE id=:'b' RETURNING id;
RESET ROLE;
SELECT count(*) FROM couples;
SELECT count(*) FROM messaging.messages;
SELECT count(*) FROM messaging.conversation_keys;
DO $test$ BEGIN
 IF EXISTS(SELECT FROM users) OR EXISTS(SELECT FROM couples) OR EXISTS(SELECT FROM messaging.messages)
 OR EXISTS(SELECT FROM messaging.conversation_keys) OR EXISTS(SELECT FROM vehicle_files)
 THEN RAISE EXCEPTION 'Erasure incomplete'; END IF;
END $test$;
ROLLBACK;
