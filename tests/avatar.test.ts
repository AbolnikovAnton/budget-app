import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { avatarCrop, avatarUrl, AVATAR_SIZE, AVATAR_MAX_BYTES } from "../lib/avatar.ts";
import { normalizeAvatar } from "../lib/avatar-server.ts";
test("square crop stays inside portrait/landscape source after moving and zooming", () => {
 for (const [w,h] of [[4000,3000],[3000,4000],[100,100]]) for (const z of [1,2,4]) for (const x of [0,.5,1]) for (const y of [0,.5,1]) {
  const box=avatarCrop(w,h,z,x,y);
  assert(box.left>=0 && box.top>=0 && box.left+box.size<=w && box.top+box.size<=h);
  assert.equal(box.size,Math.min(w,h)/z);
 }
 assert.deepEqual(avatarCrop(4000,3000,1,.5,.5),{size:3000,left:500,top:0});
});
test("avatar URLs are authenticated app paths and contain version",()=>{
 assert.equal(avatarUrl("abc",null),"");
 assert.equal(avatarUrl("abc","v1"),"/api/budget/avatar/abc?v=v1");
});
test("server re-encodes valid 160px crop as compact WebP and rejects invalid content", async()=>{
 const image=await sharp({create:{width:AVATAR_SIZE,height:AVATAR_SIZE,channels:3,background:"#b1d6bd"}}).jpeg().toBuffer();
 const data="data:image/jpeg;base64,"+image.toString("base64");
 const result=await normalizeAvatar(data);const meta=await sharp(result).metadata();
 assert.equal(meta.format,"webp");assert.equal(meta.width,AVATAR_SIZE);assert.equal(meta.height,AVATAR_SIZE);assert(result.length<=AVATAR_MAX_BYTES);
 await assert.rejects(normalizeAvatar("data:image/svg+xml;base64,PHN2Zz4="),/invalidAvatar/);
 await assert.rejects(normalizeAvatar("data:image/webp;base64,"+image.toString("base64")),/invalidAvatar/);
 const tooLarge=await sharp({create:{width:161,height:161,channels:3,background:"#fff"}}).webp().toBuffer();
 await assert.rejects(normalizeAvatar("data:image/webp;base64,"+tooLarge.toString("base64")),/invalidAvatar/);
});
