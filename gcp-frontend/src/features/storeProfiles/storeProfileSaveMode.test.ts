import assert from "node:assert/strict";
import test from "node:test";

import { resolveStoreProfileSaveMode } from "./storeProfileSaveMode";

test("admins use the full profile save for either kind of change", () => {
  assert.equal(
    resolveStoreProfileSaveMode({
      canEditProfile: true,
      canEditTags: true,
      profileDirty: true,
      tagsDirty: false,
    }),
    "profile",
  );
  assert.equal(
    resolveStoreProfileSaveMode({
      canEditProfile: true,
      canEditTags: true,
      profileDirty: false,
      tagsDirty: true,
    }),
    "profile",
  );
});

test("tag-capable viewers use only the tag save", () => {
  assert.equal(
    resolveStoreProfileSaveMode({
      canEditProfile: false,
      canEditTags: true,
      profileDirty: false,
      tagsDirty: true,
    }),
    "tags",
  );
});

test("read-only or unchanged profiles cannot be saved", () => {
  assert.equal(
    resolveStoreProfileSaveMode({
      canEditProfile: false,
      canEditTags: false,
      profileDirty: false,
      tagsDirty: true,
    }),
    null,
  );
  assert.equal(
    resolveStoreProfileSaveMode({
      canEditProfile: false,
      canEditTags: true,
      profileDirty: false,
      tagsDirty: false,
    }),
    null,
  );
});
