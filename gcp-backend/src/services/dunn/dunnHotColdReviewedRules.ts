import type { DunnHotColdRule } from "./dunnHotColdAthena.service";

/**
 * Exact POS pairs reviewed after the initial workbook import. Item IDs are
 * reused across unrelated buttons, so every correction must include both the
 * ID and the exact button name.
 */
export const DUNN_HOT_COLD_REVIEWED_RULES: readonly DunnHotColdRule[] = [
  {
    itemId: "4753",
    buttonName: "MCoffee+Espresso",
    drinkName: "Medium Coffee + Espresso",
    classification: "variable",
  },
  {
    itemId: "4755",
    buttonName: "SCoffee+Espresso",
    drinkName: "Small Coffee + Espresso",
    classification: "variable",
  },
  {
    itemId: "3280",
    buttonName: "MCoffee+Espresso",
    drinkName: "Medium Coffee + Espresso",
    classification: "variable",
  },
  {
    itemId: "4955",
    buttonName: "PhillyCheeseSteakBurrito",
    drinkName: null,
    classification: "excluded",
  },
  {
    itemId: "6775",
    buttonName: "ChickenSausageSandwich",
    drinkName: null,
    classification: "excluded",
  },
  {
    itemId: "4774",
    buttonName: "BulkGiftCard",
    drinkName: null,
    classification: "excluded",
  },
  {
    itemId: "3598",
    buttonName: "WholeTheUltimateClubSandwich",
    drinkName: null,
    classification: "excluded",
  },
  {
    itemId: "3105",
    buttonName: "WholeTheUltimateClubSandwich",
    drinkName: null,
    classification: "excluded",
  },
  {
    itemId: "3166",
    buttonName: "OpenFood",
    drinkName: null,
    classification: "excluded",
  },
  {
    itemId: "6517",
    buttonName: "ChickenSausage&SwissEnglishMuffin",
    drinkName: null,
    classification: "excluded",
  },
  {
    itemId: "5504",
    buttonName: "MuffinSausageEgg&Cheese",
    drinkName: null,
    classification: "excluded",
  },
  {
    itemId: "3080",
    buttonName: "CinnamonTwist",
    drinkName: null,
    classification: "excluded",
  },
  {
    itemId: "3932",
    buttonName: "PistachioMuffin",
    drinkName: null,
    classification: "excluded",
  },
  {
    itemId: "3059",
    buttonName: "Hashbrowns",
    drinkName: null,
    classification: "excluded",
  },
  {
    itemId: "5249",
    buttonName: "LBrownButterPumpkinShakenColdBrewwithOatSoftWhip",
    drinkName: "Large Brown Butter Pumpkin Shaken Cold Brew with Oat Soft Whip",
    classification: "cold",
  },
  {
    itemId: "5251",
    buttonName: "MBrownButterPumpkinShakenColdBrewwithOatSoftWhip",
    drinkName:
      "Medium Brown Butter Pumpkin Shaken Cold Brew with Oat Soft Whip",
    classification: "cold",
  },
  {
    itemId: "5250",
    buttonName: "SBrownButterPumpkinShakenColdBrewwithOatSoftWhip",
    drinkName: "Small Brown Butter Pumpkin Shaken Cold Brew with Oat Soft Whip",
    classification: "cold",
  },
  {
    itemId: "3097",
    buttonName: "XLEspressotini",
    drinkName: "XL Espressotini",
    classification: "variable",
  },
  {
    itemId: "4771",
    buttonName: "XLBerryBlastRedBullInfusion",
    drinkName: "XL Red Bull Infusion Berry Blast",
    classification: "cold",
  },
  {
    itemId: "5855",
    buttonName: "SCustomShakenEspresso",
    drinkName: "Small Custom Shaken Espresso",
    classification: "cold",
  },
  {
    itemId: "4995",
    buttonName: "SCustomShakenEspresso",
    drinkName: "Small Custom Shaken Espresso",
    classification: "cold",
  },
  {
    itemId: "5858",
    buttonName: "MCustomShakenEspresso",
    drinkName: "Medium Custom Shaken Espresso",
    classification: "cold",
  },
  {
    itemId: "3753",
    buttonName: "MSmoothie",
    drinkName: "Medium Smoothie",
    classification: "cold",
  },
  {
    itemId: "3638",
    buttonName: "SChaiFrappe",
    drinkName: "Small Chai Frappe",
    classification: "cold",
  },
  {
    itemId: "3613",
    buttonName: "MCoffeeFrappe",
    drinkName: "Medium Coffee Frappe",
    classification: "cold",
  },
  {
    itemId: "5057",
    buttonName: "LNitroColdBrew",
    drinkName: "Large Nitro Cold Brew",
    classification: "cold",
  },
  {
    itemId: "5128",
    buttonName: "LArniePalmer",
    drinkName: "Large Arnie Palmer",
    classification: "cold",
  },
  {
    itemId: "3862",
    buttonName: "MArniePalmer",
    drinkName: "Medium Arnie Palmer",
    classification: "cold",
  },
  {
    itemId: "3845",
    buttonName: "SChocolateMilk",
    drinkName: "Small Chocolate Milk",
    classification: "variable",
  },
  {
    itemId: "5858",
    buttonName: "MSaltedCaramelShakenColdBrew",
    drinkName: "Medium Salted Caramel Shaken Cold Brew",
    classification: "cold",
  },
  {
    itemId: "3279",
    buttonName: "LBrewedCoffee",
    drinkName: "Large Brewed Coffee",
    classification: "hot",
  },
  {
    itemId: "3280",
    buttonName: "MBrewedCoffee",
    drinkName: "Medium Brewed Coffee",
    classification: "hot",
  },
  {
    itemId: "4771",
    buttonName: "SBrewedCoffee",
    drinkName: "Small Brewed Coffee",
    classification: "hot",
  },
  {
    itemId: "4749",
    buttonName: "MCappuccino",
    drinkName: "Medium Cappuccino",
    classification: "hot",
  },
  {
    itemId: "4747",
    buttonName: "SCappuccino",
    drinkName: "Small Cappuccino",
    classification: "hot",
  },
  {
    itemId: "3890",
    buttonName: "SWhiteHotChocolate",
    drinkName: "Small White Hot Chocolate",
    classification: "hot",
  },
] as const;
