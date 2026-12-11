export type DaypartBrandKey = "rusty_taco" | "dunn_brothers" | "mooyah";

export type DaypartDefinition = Readonly<{
  daypart: string;
  window: string;
  startHour: number;
  endHour: number;
}>;

export type DaypartProfile = readonly DaypartDefinition[];

const RUSTY_TACO_DAYPARTS = [
  {
    daypart: "Breakfast",
    window: "5:00am - 10:00am",
    startHour: 5,
    endHour: 10,
  },
  {
    daypart: "Lunch",
    window: "10:00am - 2:00pm",
    startHour: 10,
    endHour: 14,
  },
  {
    daypart: "Afternoon",
    window: "2:00pm - 5:00pm",
    startHour: 14,
    endHour: 17,
  },
  {
    daypart: "Dinner",
    window: "5:00pm - 9:00pm",
    startHour: 17,
    endHour: 21,
  },
  {
    daypart: "Late Night",
    window: "9:00pm - 5:00am",
    startHour: 21,
    endHour: 5,
  },
] as const satisfies DaypartProfile;

const DUNN_BROTHERS_DAYPARTS = [
  {
    daypart: "Breakfast",
    window: "5:00am - 11:00am",
    startHour: 5,
    endHour: 11,
  },
  {
    daypart: "Lunch",
    window: "11:00am - 2:00pm",
    startHour: 11,
    endHour: 14,
  },
  {
    daypart: "Afternoon",
    window: "2:00pm - 5:00pm",
    startHour: 14,
    endHour: 17,
  },
  {
    daypart: "Closing",
    window: "5:00pm - 7:00pm",
    startHour: 17,
    endHour: 19,
  },
] as const satisfies DaypartProfile;

const MOOYAH_DAYPARTS = [
  {
    daypart: "Lunch",
    window: "10:00am - 2:00pm",
    startHour: 10,
    endHour: 14,
  },
  {
    daypart: "Afternoon",
    window: "2:00pm - 5:00pm",
    startHour: 14,
    endHour: 17,
  },
  {
    daypart: "Dinner",
    window: "5:00pm - 10:00pm",
    startHour: 17,
    endHour: 22,
  },
] as const satisfies DaypartProfile;

export const DAYPART_PROFILES = {
  rusty_taco: RUSTY_TACO_DAYPARTS,
  dunn_brothers: DUNN_BROTHERS_DAYPARTS,
  mooyah: MOOYAH_DAYPARTS,
} as const satisfies Record<DaypartBrandKey, DaypartProfile>;

const ALLOW_UNASSIGNED_HOURS = new Set<DaypartBrandKey>([
  "dunn_brothers",
  "mooyah",
]);

function includesHour(definition: DaypartDefinition, hour: number): boolean {
  if (definition.startHour < definition.endHour) {
    return hour >= definition.startHour && hour < definition.endHour;
  }
  return hour >= definition.startHour || hour < definition.endHour;
}

function validateProfile(
  brandKey: DaypartBrandKey,
  profile: DaypartProfile,
): void {
  const names = new Set<string>();

  for (const definition of profile) {
    if (!definition.daypart.trim() || !definition.window.trim()) {
      throw new Error(`${brandKey} daypart labels and windows are required`);
    }
    if (names.has(definition.daypart)) {
      throw new Error(
        `${brandKey} has a duplicate daypart: ${definition.daypart}`,
      );
    }
    names.add(definition.daypart);

    if (
      !Number.isInteger(definition.startHour) ||
      !Number.isInteger(definition.endHour) ||
      definition.startHour < 0 ||
      definition.startHour > 23 ||
      definition.endHour < 0 ||
      definition.endHour > 24 ||
      definition.startHour === definition.endHour
    ) {
      throw new Error(
        `${brandKey} has an invalid ${definition.daypart} hour range`,
      );
    }
  }

  for (let hour = 0; hour < 24; hour += 1) {
    const matches = profile.filter((definition) =>
      includesHour(definition, hour),
    );
    if (
      matches.length > 1 ||
      (matches.length === 0 && !ALLOW_UNASSIGNED_HOURS.has(brandKey))
    ) {
      throw new Error(
        `${brandKey} has an invalid daypart assignment for hour ${hour}`,
      );
    }
  }
}

for (const brandKey of Object.keys(DAYPART_PROFILES) as DaypartBrandKey[]) {
  validateProfile(brandKey, DAYPART_PROFILES[brandKey]);
}

export function getDaypartProfile(brandKey: DaypartBrandKey): DaypartProfile {
  return DAYPART_PROFILES[brandKey];
}

export function getDaypartForHour(
  brandKey: DaypartBrandKey,
  hour: number,
): DaypartDefinition | null {
  if (!Number.isFinite(hour)) return null;
  const normalizedHour = ((Math.trunc(hour) % 24) + 24) % 24;
  return (
    DAYPART_PROFILES[brandKey].find((definition) =>
      includesHour(definition, normalizedHour),
    ) ?? null
  );
}
