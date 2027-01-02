import test from "node:test";
import assert from "node:assert/strict";
import {contactLink,contactLookup,contactProfile,validContactCommand} from "../src/lib/contact-input.mjs";

test("friend invitations use a strictly scoped fragment, distinct from joining a couple",()=>{
  const origin="https://two.test",code="a".repeat(64);
  assert.equal(contactLink(origin+"/space#friend="+code,origin),code);
  for(const invalid of ["/space?friend="+code,"/join/"+code,"/space#friend="+code+"x",".example/space#friend="+code]){
    assert.equal(contactLink(origin+invalid,origin),null);
    assert.equal(contactLookup(origin+invalid),null);
  }
  assert.deepEqual(contactLookup("@Friend_123"),{handle:"friend_123"});
  for(const bad of ["*@","a","x@y.test","alex%","a b c","Аlex",{}])assert.equal(contactLookup(bad),null);
});

test("contact identity is opt-in and does not reuse account or partner details",()=>{
  const profile={name:"Лена",avatar:"🌿",inbox:"links",handle:""};
  assert.deepEqual(contactProfile({...profile,email:"hidden",partner:"hidden"}),profile);
  assert.deepEqual(contactProfile({...profile,handle:" @ABC "}),{...profile,handle:"abc"});
  for(const patch of [{inbox:"open"},{avatar:"external"},{inbox:"friends"},{name:"\u202eName"},{handle:"a.b"}]){
    assert.equal(contactProfile({...profile,...patch}),null);
  }
  const account="12345678-1234-1234-1234-123456789012";
  assert.equal(validContactCommand({action:"accept",id:account}),false);
  assert.equal(validContactCommand({account,action:"pair",id:account,enabled:"false"}),false);
  assert.equal(validContactCommand({account,action:"pair",id:account,enabled:false}),true);
});
