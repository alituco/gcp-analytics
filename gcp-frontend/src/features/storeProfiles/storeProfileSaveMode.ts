export type StoreProfileSaveMode = "profile" | "tags" | null;

export function resolveStoreProfileSaveMode(input: {
  canEditProfile: boolean;
  canEditTags: boolean;
  profileDirty: boolean;
  tagsDirty: boolean;
}): StoreProfileSaveMode {
  if (input.canEditProfile && (input.profileDirty || input.tagsDirty)) {
    return "profile";
  }
  if (input.canEditTags && input.tagsDirty) {
    return "tags";
  }
  return null;
}
