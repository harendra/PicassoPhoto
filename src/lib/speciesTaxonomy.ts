import type { Asset, SpeciesLevel } from "../types";
import { SUBJECT_BURST_WINDOW_MS } from "./subjectBurstSampler";
import { resolveAssetGeography } from "./speciesGeography";
import type { BioRegion, ResolvedGeography } from "./speciesGeography";

export type WildlifeCategory = "birds" | "animals";

export interface FamilyEntry {
  id: string;
  label: string; // e.g. "Warbler", "Gull", "Swan", "Bear", "Fox"
  category: WildlifeCategory;
  prompts: string[];
}

export interface SpeciesEntry {
  id: string;
  name: string; // e.g. "Japanese Bush Warbler", "California Gull", "Mute Swan"
  scientificName: string; // e.g. "Horornis diphone"
  family: string; // Matches FamilyEntry.label
  category: WildlifeCategory;
  regions: BioRegion[];
}

const ALL_NON_POLAR: BioRegion[] = [
  "na_west",
  "na_east",
  "neotropics",
  "europe",
  "east_asia",
  "south_asia",
  "africa",
  "mena",
  "oceania",
];

// ============================================================================
// LEVEL 1: BIRD & ANIMAL FAMILIES (Common Fallback Groups)
// ============================================================================

export const WILDLIFE_FAMILIES: FamilyEntry[] = [
  // ---------- BIRDS ----------
  {
    id: "bird-warbler",
    label: "Warbler",
    category: "birds",
    prompts: [
      "a wildlife photograph of a small songbird warbler perched on a branch",
      "a close-up nature photo of a warbler bird",
    ],
  },
  {
    id: "bird-gull",
    label: "Gull",
    category: "birds",
    prompts: [
      "a wildlife photograph of a seagull or gull by the ocean or coast",
      "a nature photo of a white and grey gull bird",
    ],
  },
  {
    id: "bird-swan",
    label: "Swan",
    category: "birds",
    prompts: [
      "a wildlife photograph of a graceful long-necked swan swimming on water",
      "a nature photo of a swan bird on a lake",
    ],
  },
  {
    id: "bird-duck",
    label: "Duck",
    category: "birds",
    prompts: [
      "a wildlife photograph of a duck waterfowl swimming on a pond or lake",
      "a nature photo of a wild duck bird",
    ],
  },
  {
    id: "bird-goose",
    label: "Goose",
    category: "birds",
    prompts: [
      "a wildlife photograph of a wild goose standing or flying",
      "a nature photo of a goose waterfowl bird",
    ],
  },
  {
    id: "bird-heron",
    label: "Heron",
    category: "birds",
    prompts: [
      "a wildlife photograph of a tall wading heron bird in shallow water",
      "a nature photo of a heron with long legs and sharp bill",
    ],
  },
  {
    id: "bird-egret",
    label: "Egret",
    category: "birds",
    prompts: [
      "a wildlife photograph of a slender white egret wading bird",
      "a nature photo of a white egret in wetlands",
    ],
  },
  {
    id: "bird-eagle",
    label: "Eagle",
    category: "birds",
    prompts: [
      "a wildlife photograph of a large majestic eagle bird of prey",
      "a nature photo of an eagle perched or soaring with broad wings",
    ],
  },
  {
    id: "bird-hawk",
    label: "Hawk",
    category: "birds",
    prompts: [
      "a wildlife photograph of a hawk or buzzard raptor bird of prey",
      "a nature photo of a perched or flying hawk",
    ],
  },
  {
    id: "bird-osprey",
    label: "Osprey",
    category: "birds",
    prompts: [
      "a wildlife photograph of an osprey fish hawk diving or perched",
      "a nature photo of an osprey raptor bird",
    ],
  },
  {
    id: "bird-owl",
    label: "Owl",
    category: "birds",
    prompts: [
      "a wildlife photograph of an owl with large round eyes perched in a tree",
      "a close-up nature photo of a wild owl bird",
    ],
  },
  {
    id: "bird-falcon",
    label: "Falcon",
    category: "birds",
    prompts: [
      "a wildlife photograph of a falcon or kestrel bird of prey",
      "a nature photo of a sleek falcon with pointed wings",
    ],
  },
  {
    id: "bird-vulture",
    label: "Vulture",
    category: "birds",
    prompts: [
      "a wildlife photograph of a vulture or condor scavenger bird",
      "a nature photo of a vulture with bare head",
    ],
  },
  {
    id: "bird-kingfisher",
    label: "Kingfisher",
    category: "birds",
    prompts: [
      "a wildlife photograph of a colorful kingfisher bird with a long dagger bill",
      "a close-up nature photo of a kingfisher perched over water",
    ],
  },
  {
    id: "bird-woodpecker",
    label: "Woodpecker",
    category: "birds",
    prompts: [
      "a wildlife photograph of a woodpecker clinging to a tree trunk",
      "a close-up nature photo of a woodpecker bird",
    ],
  },
  {
    id: "bird-hummingbird",
    label: "Hummingbird",
    category: "birds",
    prompts: [
      "a wildlife photograph of a tiny iridescent hummingbird hovering near a flower",
      "a close-up photo of a hummingbird with a slender needle bill",
    ],
  },
  {
    id: "bird-robin",
    label: "Robin",
    category: "birds",
    prompts: [
      "a wildlife photograph of a robin songbird with a red or orange breast",
      "a nature photo of a robin bird perched outdoors",
    ],
  },
  {
    id: "bird-sparrow",
    label: "Sparrow",
    category: "birds",
    prompts: [
      "a wildlife photograph of a small brown streaked sparrow bird",
      "a nature photo of a sparrow perched on a twig",
    ],
  },
  {
    id: "bird-finch",
    label: "Finch",
    category: "birds",
    prompts: [
      "a wildlife photograph of a small finch or goldfinch with a conical seed-eating bill",
      "a close-up nature photo of a finch songbird",
    ],
  },
  {
    id: "bird-cardinal",
    label: "Cardinal",
    category: "birds",
    prompts: [
      "a wildlife photograph of a crested cardinal songbird",
      "a nature photo of a red cardinal bird perched on a branch",
    ],
  },
  {
    id: "bird-chickadee",
    label: "Chickadee",
    category: "birds",
    prompts: [
      "a wildlife photograph of a tiny chickadee or tit songbird with dark cap",
      "a close-up photo of a chickadee or titmouse bird",
    ],
  },
  {
    id: "bird-crow",
    label: "Crow",
    category: "birds",
    prompts: [
      "a wildlife photograph of a black crow or raven corvid bird",
      "a nature photo of a raven or crow",
    ],
  },
  {
    id: "bird-jay",
    label: "Jay",
    category: "birds",
    prompts: [
      "a wildlife photograph of a colorful jay corvid bird",
      "a nature photo of a blue jay or scrub jay perched",
    ],
  },
  {
    id: "bird-magpie",
    label: "Magpie",
    category: "birds",
    prompts: [
      "a wildlife photograph of a black and white long-tailed magpie bird",
      "a nature photo of a magpie",
    ],
  },
  {
    id: "bird-pigeon",
    label: "Dove",
    category: "birds",
    prompts: [
      "a wildlife photograph of a pigeon or dove bird",
      "a nature photo of a dove perched on a branch or ground",
    ],
  },
  {
    id: "bird-parrot",
    label: "Parrot",
    category: "birds",
    prompts: [
      "a wildlife photograph of a colorful parrot, macaw, or cockatoo with a hooked beak",
      "a nature photo of a wild parrot bird",
    ],
  },
  {
    id: "bird-penguin",
    label: "Penguin",
    category: "birds",
    prompts: [
      "a wildlife photograph of a flightless black and white penguin bird",
      "a nature photo of a penguin on ice or rocky shore",
    ],
  },
  {
    id: "bird-flamingo",
    label: "Flamingo",
    category: "birds",
    prompts: [
      "a wildlife photograph of a tall pink flamingo wading bird",
      "a nature photo of flamingos standing in shallow water",
    ],
  },
  {
    id: "bird-pelican",
    label: "Pelican",
    category: "birds",
    prompts: [
      "a wildlife photograph of a large pelican waterbird with a throat pouch",
      "a nature photo of a pelican gliding over water",
    ],
  },
  {
    id: "bird-cormorant",
    label: "Cormorant",
    category: "birds",
    prompts: [
      "a wildlife photograph of a dark long-necked cormorant diving bird",
      "a nature photo of a cormorant drying its wings",
    ],
  },
  {
    id: "bird-sandpiper",
    label: "Sandpiper",
    category: "birds",
    prompts: [
      "a wildlife photograph of a sandpiper or shorebird wading along the beach",
      "a nature photo of a slender-billed sandpiper shorebird",
    ],
  },
  {
    id: "bird-plover",
    label: "Plover",
    category: "birds",
    prompts: [
      "a wildlife photograph of a plover or killdeer shorebird on sand or mudflats",
      "a nature photo of a short-billed plover bird",
    ],
  },
  {
    id: "bird-tern",
    label: "Tern",
    category: "birds",
    prompts: [
      "a wildlife photograph of a slender seabird tern with forked tail and black cap",
      "a nature photo of a tern hovering over the sea",
    ],
  },
  {
    id: "bird-crane",
    label: "Crane",
    category: "birds",
    prompts: [
      "a wildlife photograph of a tall crane bird standing in a meadow or marsh",
      "a nature photo of cranes dancing or flying",
    ],
  },
  {
    id: "bird-stork",
    label: "Stork",
    category: "birds",
    prompts: [
      "a wildlife photograph of a large long-legged stork bird with heavy bill",
      "a nature photo of a stork nesting or wading",
    ],
  },
  {
    id: "bird-swallow",
    label: "Swallow",
    category: "birds",
    prompts: [
      "a wildlife photograph of a streamlined swallow bird with forked tail",
      "a nature photo of a barn swallow or tree swallow",
    ],
  },
  {
    id: "bird-wren",
    label: "Wren",
    category: "birds",
    prompts: [
      "a wildlife photograph of a tiny brown wren bird with cocked upright tail",
      "a close-up nature photo of a wren",
    ],
  },
  {
    id: "bird-puffin",
    label: "Puffin",
    category: "birds",
    prompts: [
      "a wildlife photograph of a puffin seabird with brightly colored beak",
      "a nature photo of a puffin on a sea cliff",
    ],
  },
  {
    id: "bird-pheasant",
    label: "Pheasant",
    category: "birds",
    prompts: [
      "a wildlife photograph of a gamebird pheasant, grouse, or quail",
      "a nature photo of a colorful pheasant bird on the ground",
    ],
  },
  {
    id: "bird-peacock",
    label: "Peafowl",
    category: "birds",
    prompts: [
      "a wildlife photograph of a peacock peafowl with iridescent tail feathers",
      "a nature photo of a peacock bird",
    ],
  },
  {
    id: "bird-toucan",
    label: "Toucan",
    category: "birds",
    prompts: [
      "a wildlife photograph of a tropical toucan bird with a huge colorful bill",
      "a nature photo of a toucan in rainforest trees",
    ],
  },
  {
    id: "bird-albatross",
    label: "Albatross",
    category: "birds",
    prompts: [
      "a wildlife photograph of an albatross ocean seabird with huge wingspan",
      "a nature photo of an albatross gliding over waves",
    ],
  },

  // ---------- ANIMALS ----------
  {
    id: "animal-deer",
    label: "Deer",
    category: "animals",
    prompts: [
      "a wildlife photograph of a wild deer in a forest or meadow",
      "a nature photo of a deer mammal with antlers or fawn spots",
    ],
  },
  {
    id: "animal-elk",
    label: "Elk",
    category: "animals",
    prompts: [
      "a wildlife photograph of a large bull elk or wapiti with sweeping antlers",
      "a nature photo of an elk in mountains or meadow",
    ],
  },
  {
    id: "animal-moose",
    label: "Moose",
    category: "animals",
    prompts: [
      "a wildlife photograph of a giant moose with broad palmate antlers",
      "a nature photo of a moose wading in water or forest",
    ],
  },
  {
    id: "animal-bear",
    label: "Bear",
    category: "animals",
    prompts: [
      "a wildlife photograph of a wild bear mammal in nature",
      "a nature photo of a grizzly bear, black bear, or polar bear",
    ],
  },
  {
    id: "animal-wolf",
    label: "Wolf",
    category: "animals",
    prompts: [
      "a wildlife photograph of a wild wolf in forest or snow",
      "a nature photo of a gray wolf canine",
    ],
  },
  {
    id: "animal-fox",
    label: "Fox",
    category: "animals",
    prompts: [
      "a wildlife photograph of a fox with pointed ears and bushy tail",
      "a nature photo of a wild fox in grass or snow",
    ],
  },
  {
    id: "animal-coyote",
    label: "Coyote",
    category: "animals",
    prompts: [
      "a wildlife photograph of a wild coyote in open grassland or desert",
      "a nature photo of a coyote canine",
    ],
  },
  {
    id: "animal-lion",
    label: "Lion",
    category: "animals",
    prompts: [
      "a wildlife photograph of a lion or lioness big cat on savanna",
      "a nature photo of a wild lion",
    ],
  },
  {
    id: "animal-tiger",
    label: "Tiger",
    category: "animals",
    prompts: [
      "a wildlife photograph of a striped orange tiger big cat",
      "a nature photo of a wild tiger",
    ],
  },
  {
    id: "animal-leopard",
    label: "Leopard",
    category: "animals",
    prompts: [
      "a wildlife photograph of a spotted leopard or snow leopard big cat",
      "a nature photo of a wild leopard in a tree or rocks",
    ],
  },
  {
    id: "animal-cheetah",
    label: "Cheetah",
    category: "animals",
    prompts: [
      "a wildlife photograph of a slender spotted cheetah big cat with tear marks",
      "a nature photo of a cheetah on savanna",
    ],
  },
  {
    id: "animal-jaguar",
    label: "Jaguar",
    category: "animals",
    prompts: [
      "a wildlife photograph of a muscular spotted jaguar big cat",
      "a nature photo of a wild jaguar near a river",
    ],
  },
  {
    id: "animal-cougar",
    label: "Cougar",
    category: "animals",
    prompts: [
      "a wildlife photograph of a tawny cougar, puma, or mountain lion big cat",
      "a nature photo of a mountain lion",
    ],
  },
  {
    id: "animal-elephant",
    label: "Elephant",
    category: "animals",
    prompts: [
      "a wildlife photograph of a large elephant with trunk and tusks",
      "a nature photo of elephants walking in the wild",
    ],
  },
  {
    id: "animal-giraffe",
    label: "Giraffe",
    category: "animals",
    prompts: [
      "a wildlife photograph of a tall spotted giraffe with a very long neck",
      "a nature photo of a giraffe browsing trees",
    ],
  },
  {
    id: "animal-zebra",
    label: "Zebra",
    category: "animals",
    prompts: [
      "a wildlife photograph of a black and white striped zebra",
      "a nature photo of zebras grazing on plains",
    ],
  },
  {
    id: "animal-rhino",
    label: "Rhinoceros",
    category: "animals",
    prompts: [
      "a wildlife photograph of a heavy rhinoceros with horns on its snout",
      "a nature photo of a wild rhino",
    ],
  },
  {
    id: "animal-hippo",
    label: "Hippopotamus",
    category: "animals",
    prompts: [
      "a wildlife photograph of a hippopotamus in a river or mud",
      "a nature photo of a hippo",
    ],
  },
  {
    id: "animal-bison",
    label: "Bison",
    category: "animals",
    prompts: [
      "a wildlife photograph of a massive shaggy bison or buffalo",
      "a nature photo of a bison grazing on plains",
    ],
  },
  {
    id: "animal-antelope",
    label: "Antelope",
    category: "animals",
    prompts: [
      "a wildlife photograph of a graceful horned antelope, gazelle, or impala",
      "a nature photo of an antelope running on grasslands",
    ],
  },
  {
    id: "animal-monkey",
    label: "Monkey",
    category: "animals",
    prompts: [
      "a wildlife photograph of a wild monkey or macaque primate",
      "a nature photo of a monkey in trees or rocks",
    ],
  },
  {
    id: "animal-ape",
    label: "Ape",
    category: "animals",
    prompts: [
      "a wildlife photograph of a great ape, gorilla, chimpanzee, or orangutan",
      "a nature photo of a wild ape primate",
    ],
  },
  {
    id: "animal-squirrel",
    label: "Squirrel",
    category: "animals",
    prompts: [
      "a wildlife photograph of a small bushy-tailed squirrel or chipmunk rodent",
      "a close-up nature photo of a squirrel holding a nut",
    ],
  },
  {
    id: "animal-rabbit",
    label: "Rabbit",
    category: "animals",
    prompts: [
      "a wildlife photograph of a long-eared wild rabbit or hare",
      "a nature photo of a bunny rabbit in grass",
    ],
  },
  {
    id: "animal-raccoon",
    label: "Raccoon",
    category: "animals",
    prompts: [
      "a wildlife photograph of a masked raccoon with ringed tail",
      "a nature photo of a raccoon",
    ],
  },
  {
    id: "animal-otter",
    label: "Otter",
    category: "animals",
    prompts: [
      "a wildlife photograph of a playful otter swimming or floating in water",
      "a nature photo of a sea otter or river otter",
    ],
  },
  {
    id: "animal-seal",
    label: "Seal",
    category: "animals",
    prompts: [
      "a wildlife photograph of a marine seal or sea lion resting on rocks or beach",
      "a nature photo of a seal marine mammal",
    ],
  },
  {
    id: "animal-whale",
    label: "Whale",
    category: "animals",
    prompts: [
      "a wildlife photograph of a whale breaching or showing its fluke tail in the ocean",
      "a nature photo of a whale or orca in the sea",
    ],
  },
  {
    id: "animal-dolphin",
    label: "Dolphin",
    category: "animals",
    prompts: [
      "a wildlife photograph of a dolphin leaping out of ocean waves",
      "a nature photo of dolphins swimming in the sea",
    ],
  },
  {
    id: "animal-turtle",
    label: "Turtle",
    category: "animals",
    prompts: [
      "a wildlife photograph of a shelled turtle or tortoise reptile",
      "a nature photo of a sea turtle or freshwater turtle",
    ],
  },
  {
    id: "animal-lizard",
    label: "Lizard",
    category: "animals",
    prompts: [
      "a wildlife photograph of a lizard, iguana, gecko, or chameleon reptile",
      "a close-up nature photo of a lizard",
    ],
  },
  {
    id: "animal-snake",
    label: "Snake",
    category: "animals",
    prompts: [
      "a wildlife photograph of a wild snake reptile coiled on the ground or branch",
      "a nature photo of a snake",
    ],
  },
  {
    id: "animal-frog",
    label: "Frog",
    category: "animals",
    prompts: [
      "a wildlife photograph of a frog or toad amphibian on a leaf or near water",
      "a close-up nature photo of a tree frog",
    ],
  },
  {
    id: "animal-kangaroo",
    label: "Kangaroo",
    category: "animals",
    prompts: [
      "a wildlife photograph of a kangaroo or wallaby marsupial in Australia",
      "a nature photo of a kangaroo standing upright",
    ],
  },
  {
    id: "animal-koala",
    label: "Koala",
    category: "animals",
    prompts: [
      "a wildlife photograph of a grey fluffy koala resting in a eucalyptus tree",
      "a nature photo of a koala marsupial",
    ],
  },
  {
    id: "animal-horse",
    label: "Horse",
    category: "animals",
    prompts: [
      "a photograph of a horse or wild mustang in a pasture or meadow",
      "a nature photo of a horse",
    ],
  },
  {
    id: "animal-dog",
    label: "Dog",
    category: "animals",
    prompts: [
      "a photograph of a domestic pet dog outdoors or at home",
      "a portrait photo of a dog",
    ],
  },
  {
    id: "animal-cat",
    label: "Cat",
    category: "animals",
    prompts: [
      "a photograph of a domestic pet cat or kitten",
      "a portrait photo of a house cat",
    ],
  },
  {
    id: "animal-sheep",
    label: "Sheep",
    category: "animals",
    prompts: [
      "a wildlife photograph of a wild bighorn sheep, mountain goat, or domestic sheep",
      "a nature photo of sheep or mountain goat",
    ],
  },
  {
    id: "animal-butterfly",
    label: "Butterfly",
    category: "animals",
    prompts: [
      "a macro wildlife photograph of a colorful butterfly perched on a flower",
      "a close-up nature photo of a butterfly insect",
    ],
  },
  {
    id: "animal-dragonfly",
    label: "Dragonfly",
    category: "animals",
    prompts: [
      "a macro wildlife photograph of a dragonfly with transparent wings",
      "a close-up nature photo of a dragonfly insect",
    ],
  },
];

// ============================================================================
// LEVEL 2: GEOGRAPHY-TAGGED FINE-GRAINED SPECIES CATALOG
// ============================================================================

export const WILDLIFE_SPECIES: SpeciesEntry[] = [
  // ---------- WARBLERS ----------
  {
    id: "sp-japanese-bush-warbler",
    name: "Japanese Bush Warbler",
    scientificName: "Horornis diphone",
    family: "Warbler",
    category: "birds",
    regions: ["east_asia"],
  },
  {
    id: "sp-yellow-warbler",
    name: "Yellow Warbler",
    scientificName: "Setophaga petechia",
    family: "Warbler",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-yellow-rumped-warbler",
    name: "Yellow-rumped Warbler",
    scientificName: "Setophaga coronata",
    family: "Warbler",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-townsends-warbler",
    name: "Townsend's Warbler",
    scientificName: "Setophaga townsendi",
    family: "Warbler",
    category: "birds",
    regions: ["na_west", "neotropics"],
  },
  {
    id: "sp-blackburnian-warbler",
    name: "Blackburnian Warbler",
    scientificName: "Setophaga fusca",
    family: "Warbler",
    category: "birds",
    regions: ["na_east", "neotropics"],
  },
  {
    id: "sp-common-yellowthroat",
    name: "Common Yellowthroat",
    scientificName: "Geothlypis trichas",
    family: "Warbler",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-eurasian-blackcap",
    name: "Eurasian Blackcap",
    scientificName: "Sylvia atricapilla",
    family: "Warbler",
    category: "birds",
    regions: ["europe", "mena", "africa"],
  },
  {
    id: "sp-common-chiffchaff",
    name: "Common Chiffchaff",
    scientificName: "Phylloscopus collybita",
    family: "Warbler",
    category: "birds",
    regions: ["europe", "mena", "africa", "south_asia"],
  },
  {
    id: "sp-willow-warbler",
    name: "Willow Warbler",
    scientificName: "Phylloscopus trochilus",
    family: "Warbler",
    category: "birds",
    regions: ["europe", "africa"],
  },

  // ---------- GULLS ----------
  {
    id: "sp-california-gull",
    name: "California Gull",
    scientificName: "Larus californicus",
    family: "Gull",
    category: "birds",
    regions: ["na_west"],
  },
  {
    id: "sp-western-gull",
    name: "Western Gull",
    scientificName: "Larus occidentalis",
    family: "Gull",
    category: "birds",
    regions: ["na_west"],
  },
  {
    id: "sp-ring-billed-gull",
    name: "Ring-billed Gull",
    scientificName: "Larus delawarensis",
    family: "Gull",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-herring-gull",
    name: "Herring Gull",
    scientificName: "Larus argentatus",
    family: "Gull",
    category: "birds",
    regions: ["na_east", "na_west", "europe"],
  },
  {
    id: "sp-laughing-gull",
    name: "Laughing Gull",
    scientificName: "Leucophaeus atricilla",
    family: "Gull",
    category: "birds",
    regions: ["na_east", "neotropics"],
  },
  {
    id: "sp-black-headed-gull",
    name: "Black-headed Gull",
    scientificName: "Chroicocephalus ridibundus",
    family: "Gull",
    category: "birds",
    regions: ["europe", "east_asia", "south_asia", "mena"],
  },
  {
    id: "sp-black-tailed-gull",
    name: "Black-tailed Gull",
    scientificName: "Larus crassirostris",
    family: "Gull",
    category: "birds",
    regions: ["east_asia"],
  },
  {
    id: "sp-silver-gull",
    name: "Silver Gull",
    scientificName: "Chroicocephalus novaehollandiae",
    family: "Gull",
    category: "birds",
    regions: ["oceania"],
  },
  {
    id: "sp-kelp-gull",
    name: "Kelp Gull",
    scientificName: "Larus dominicanus",
    family: "Gull",
    category: "birds",
    regions: ["neotropics", "africa", "oceania", "antarctic"],
  },

  // ---------- SWANS ----------
  {
    id: "sp-mute-swan",
    name: "Mute Swan",
    scientificName: "Cygnus olor",
    family: "Swan",
    category: "birds",
    regions: ["europe", "na_east", "na_west", "east_asia", "mena"],
  },
  {
    id: "sp-trumpeter-swan",
    name: "Trumpeter Swan",
    scientificName: "Cygnus buccinator",
    family: "Swan",
    category: "birds",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-tundra-swan",
    name: "Tundra Swan",
    scientificName: "Cygnus columbianus",
    family: "Swan",
    category: "birds",
    regions: ["na_west", "na_east", "arctic", "europe", "east_asia"],
  },
  {
    id: "sp-whooper-swan",
    name: "Whooper Swan",
    scientificName: "Cygnus cygnus",
    family: "Swan",
    category: "birds",
    regions: ["europe", "east_asia", "arctic"],
  },
  {
    id: "sp-black-swan",
    name: "Black Swan",
    scientificName: "Cygnus atratus",
    family: "Swan",
    category: "birds",
    regions: ["oceania"],
  },

  // ---------- DUCKS ----------
  {
    id: "sp-mallard",
    name: "Mallard",
    scientificName: "Anas platyrhynchos",
    family: "Duck",
    category: "birds",
    regions: ["na_west", "na_east", "europe", "east_asia", "mena", "oceania"],
  },
  {
    id: "sp-wood-duck",
    name: "Wood Duck",
    scientificName: "Aix sponsa",
    family: "Duck",
    category: "birds",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-mandarin-duck",
    name: "Mandarin Duck",
    scientificName: "Aix galericulata",
    family: "Duck",
    category: "birds",
    regions: ["east_asia", "europe"],
  },
  {
    id: "sp-northern-pintail",
    name: "Northern Pintail",
    scientificName: "Anas acuta",
    family: "Duck",
    category: "birds",
    regions: ["na_west", "na_east", "europe", "east_asia", "south_asia"],
  },
  {
    id: "sp-harlequin-duck",
    name: "Harlequin Duck",
    scientificName: "Histrionicus histrionicus",
    family: "Duck",
    category: "birds",
    regions: ["na_west", "na_east", "east_asia", "europe", "arctic"],
  },
  {
    id: "sp-hooded-merganser",
    name: "Hooded Merganser",
    scientificName: "Lophodytes cucullatus",
    family: "Duck",
    category: "birds",
    regions: ["na_west", "na_east"],
  },

  // ---------- GEESE ----------
  {
    id: "sp-canada-goose",
    name: "Canada Goose",
    scientificName: "Branta canadensis",
    family: "Goose",
    category: "birds",
    regions: ["na_west", "na_east", "europe"],
  },
  {
    id: "sp-snow-goose",
    name: "Snow Goose",
    scientificName: "Anser caerulescens",
    family: "Goose",
    category: "birds",
    regions: ["na_west", "na_east", "arctic"],
  },
  {
    id: "sp-greylag-goose",
    name: "Greylag Goose",
    scientificName: "Anser anser",
    family: "Goose",
    category: "birds",
    regions: ["europe", "south_asia", "mena"],
  },
  {
    id: "sp-barnacle-goose",
    name: "Barnacle Goose",
    scientificName: "Branta leucopsis",
    family: "Goose",
    category: "birds",
    regions: ["europe", "arctic"],
  },
  {
    id: "sp-bar-headed-goose",
    name: "Bar-headed Goose",
    scientificName: "Anser indicus",
    family: "Goose",
    category: "birds",
    regions: ["south_asia", "east_asia"],
  },

  // ---------- HERONS & EGRETS ----------
  {
    id: "sp-great-blue-heron",
    name: "Great Blue Heron",
    scientificName: "Ardea herodias",
    family: "Heron",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-grey-heron",
    name: "Grey Heron",
    scientificName: "Ardea cinerea",
    family: "Heron",
    category: "birds",
    regions: ["europe", "east_asia", "south_asia", "africa", "mena"],
  },
  {
    id: "sp-black-crowned-night-heron",
    name: "Black-crowned Night Heron",
    scientificName: "Nycticorax nycticorax",
    family: "Heron",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics", "europe", "east_asia", "south_asia", "africa"],
  },
  {
    id: "sp-green-heron",
    name: "Green Heron",
    scientificName: "Butorides virescens",
    family: "Heron",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-purple-heron",
    name: "Purple Heron",
    scientificName: "Ardea purpurea",
    family: "Heron",
    category: "birds",
    regions: ["europe", "africa", "south_asia", "east_asia"],
  },
  {
    id: "sp-great-egret",
    name: "Great Egret",
    scientificName: "Ardea alba",
    family: "Egret",
    category: "birds",
    regions: ALL_NON_POLAR,
  },
  {
    id: "sp-snowy-egret",
    name: "Snowy Egret",
    scientificName: "Egretta thula",
    family: "Egret",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-little-egret",
    name: "Little Egret",
    scientificName: "Egretta garzetta",
    family: "Egret",
    category: "birds",
    regions: ["europe", "east_asia", "south_asia", "africa", "oceania", "mena"],
  },
  {
    id: "sp-cattle-egret",
    name: "Cattle Egret",
    scientificName: "Bubulcus ibis",
    family: "Egret",
    category: "birds",
    regions: ALL_NON_POLAR,
  },

  // ---------- EAGLES, HAWKS, OSPREY, OWLS, FALCONS, VULTURES ----------
  {
    id: "sp-bald-eagle",
    name: "Bald Eagle",
    scientificName: "Haliaeetus leucocephalus",
    family: "Eagle",
    category: "birds",
    regions: ["na_west", "na_east", "arctic"],
  },
  {
    id: "sp-golden-eagle",
    name: "Golden Eagle",
    scientificName: "Aquila chrysaetos",
    family: "Eagle",
    category: "birds",
    regions: ["na_west", "na_east", "europe", "east_asia", "mena"],
  },
  {
    id: "sp-white-tailed-eagle",
    name: "White-tailed Eagle",
    scientificName: "Haliaeetus albicilla",
    family: "Eagle",
    category: "birds",
    regions: ["europe", "east_asia", "arctic"],
  },
  {
    id: "sp-stellers-sea-eagle",
    name: "Steller's Sea Eagle",
    scientificName: "Haliaeetus pelagicus",
    family: "Eagle",
    category: "birds",
    regions: ["east_asia", "arctic"],
  },
  {
    id: "sp-african-fish-eagle",
    name: "African Fish Eagle",
    scientificName: "Icthyophaga vocifer",
    family: "Eagle",
    category: "birds",
    regions: ["africa"],
  },
  {
    id: "sp-harpy-eagle",
    name: "Harpy Eagle",
    scientificName: "Harpia harpyja",
    family: "Eagle",
    category: "birds",
    regions: ["neotropics"],
  },
  {
    id: "sp-wedge-tailed-eagle",
    name: "Wedge-tailed Eagle",
    scientificName: "Aquila audax",
    family: "Eagle",
    category: "birds",
    regions: ["oceania"],
  },
  {
    id: "sp-red-tailed-hawk",
    name: "Red-tailed Hawk",
    scientificName: "Buteo jamaicensis",
    family: "Hawk",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-coopers-hawk",
    name: "Cooper's Hawk",
    scientificName: "Astur cooperii",
    family: "Hawk",
    category: "birds",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-red-shouldered-hawk",
    name: "Red-shouldered Hawk",
    scientificName: "Buteo lineatus",
    family: "Hawk",
    category: "birds",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-common-buzzard",
    name: "Common Buzzard",
    scientificName: "Buteo buteo",
    family: "Hawk",
    category: "birds",
    regions: ["europe", "africa", "mena"],
  },
  {
    id: "sp-northern-harrier",
    name: "Northern Harrier",
    scientificName: "Circus hudsonius",
    family: "Hawk",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-osprey",
    name: "Osprey",
    scientificName: "Pandion haliaetus",
    family: "Osprey",
    category: "birds",
    regions: ALL_NON_POLAR,
  },
  {
    id: "sp-snowy-owl",
    name: "Snowy Owl",
    scientificName: "Bubo scandiacus",
    family: "Owl",
    category: "birds",
    regions: ["arctic", "na_west", "na_east", "europe", "east_asia"],
  },
  {
    id: "sp-great-horned-owl",
    name: "Great Horned Owl",
    scientificName: "Bubo virginianus",
    family: "Owl",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-barn-owl",
    name: "Barn Owl",
    scientificName: "Tyto alba",
    family: "Owl",
    category: "birds",
    regions: ALL_NON_POLAR,
  },
  {
    id: "sp-barred-owl",
    name: "Barred Owl",
    scientificName: "Strix varia",
    family: "Owl",
    category: "birds",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-burrowing-owl",
    name: "Burrowing Owl",
    scientificName: "Athene cunicularia",
    family: "Owl",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-eurasian-eagle-owl",
    name: "Eurasian Eagle-Owl",
    scientificName: "Bubo bubo",
    family: "Owl",
    category: "birds",
    regions: ["europe", "east_asia", "south_asia", "mena"],
  },
  {
    id: "sp-great-grey-owl",
    name: "Great Grey Owl",
    scientificName: "Strix nebulosa",
    family: "Owl",
    category: "birds",
    regions: ["na_west", "na_east", "europe", "east_asia", "arctic"],
  },
  {
    id: "sp-peregrine-falcon",
    name: "Peregrine Falcon",
    scientificName: "Falco peregrinus",
    family: "Falcon",
    category: "birds",
    regions: ALL_NON_POLAR,
  },
  {
    id: "sp-american-kestrel",
    name: "American Kestrel",
    scientificName: "Falco sparverius",
    family: "Falcon",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-common-kestrel",
    name: "Common Kestrel",
    scientificName: "Falco tinnunculus",
    family: "Falcon",
    category: "birds",
    regions: ["europe", "east_asia", "south_asia", "africa", "mena"],
  },
  {
    id: "sp-turkey-vulture",
    name: "Turkey Vulture",
    scientificName: "Cathartes aura",
    family: "Vulture",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-california-condor",
    name: "California Condor",
    scientificName: "Gymnogyps californianus",
    family: "Vulture",
    category: "birds",
    regions: ["na_west"],
  },
  {
    id: "sp-andean-condor",
    name: "Andean Condor",
    scientificName: "Vultur gryphus",
    family: "Vulture",
    category: "birds",
    regions: ["neotropics"],
  },
  {
    id: "sp-griffon-vulture",
    name: "Griffon Vulture",
    scientificName: "Gyps fulvus",
    family: "Vulture",
    category: "birds",
    regions: ["europe", "mena", "south_asia", "africa"],
  },

  // ---------- KINGFISHERS, WOODPECKERS, HUMMINGBIRDS ----------
  {
    id: "sp-common-kingfisher",
    name: "Common Kingfisher",
    scientificName: "Alcedo atthis",
    family: "Kingfisher",
    category: "birds",
    regions: ["europe", "east_asia", "south_asia", "mena"],
  },
  {
    id: "sp-belted-kingfisher",
    name: "Belted Kingfisher",
    scientificName: "Megaceryle alcyon",
    family: "Kingfisher",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-pied-kingfisher",
    name: "Pied Kingfisher",
    scientificName: "Ceryle rudis",
    family: "Kingfisher",
    category: "birds",
    regions: ["africa", "south_asia", "mena"],
  },
  {
    id: "sp-white-throated-kingfisher",
    name: "White-throated Kingfisher",
    scientificName: "Halcyon smyrnensis",
    family: "Kingfisher",
    category: "birds",
    regions: ["south_asia", "east_asia", "mena"],
  },
  {
    id: "sp-laughing-kookaburra",
    name: "Laughing Kookaburra",
    scientificName: "Dacelo novaeguineae",
    family: "Kingfisher",
    category: "birds",
    regions: ["oceania"],
  },
  {
    id: "sp-pileated-woodpecker",
    name: "Pileated Woodpecker",
    scientificName: "Dryocopus pileatus",
    family: "Woodpecker",
    category: "birds",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-downy-woodpecker",
    name: "Downy Woodpecker",
    scientificName: "Dryobates pubescens",
    family: "Woodpecker",
    category: "birds",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-acorn-woodpecker",
    name: "Acorn Woodpecker",
    scientificName: "Melanerpes formicivorus",
    family: "Woodpecker",
    category: "birds",
    regions: ["na_west", "neotropics"],
  },
  {
    id: "sp-great-spotted-woodpecker",
    name: "Great Spotted Woodpecker",
    scientificName: "Dendrocopos major",
    family: "Woodpecker",
    category: "birds",
    regions: ["europe", "east_asia", "mena"],
  },
  {
    id: "sp-annas-hummingbird",
    name: "Anna's Hummingbird",
    scientificName: "Calypte anna",
    family: "Hummingbird",
    category: "birds",
    regions: ["na_west"],
  },
  {
    id: "sp-ruby-throated-hummingbird",
    name: "Ruby-throated Hummingbird",
    scientificName: "Archilochus colubris",
    family: "Hummingbird",
    category: "birds",
    regions: ["na_east", "neotropics"],
  },
  {
    id: "sp-rufous-hummingbird",
    name: "Rufous Hummingbird",
    scientificName: "Selasphorus rufus",
    family: "Hummingbird",
    category: "birds",
    regions: ["na_west", "neotropics"],
  },

  // ---------- SONGBIRDS & CORVIDS ----------
  {
    id: "sp-american-robin",
    name: "American Robin",
    scientificName: "Turdus migratorius",
    family: "Robin",
    category: "birds",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-european-robin",
    name: "European Robin",
    scientificName: "Erithacus rubecula",
    family: "Robin",
    category: "birds",
    regions: ["europe", "mena"],
  },
  {
    id: "sp-japanese-robin",
    name: "Japanese Robin",
    scientificName: "Larvivora akahige",
    family: "Robin",
    category: "birds",
    regions: ["east_asia"],
  },
  {
    id: "sp-house-sparrow",
    name: "House Sparrow",
    scientificName: "Passer domesticus",
    family: "Sparrow",
    category: "birds",
    regions: ALL_NON_POLAR,
  },
  {
    id: "sp-white-crowned-sparrow",
    name: "White-crowned Sparrow",
    scientificName: "Zonotrichia leucophrys",
    family: "Sparrow",
    category: "birds",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-song-sparrow",
    name: "Song Sparrow",
    scientificName: "Melospiza melodia",
    family: "Sparrow",
    category: "birds",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-eurasian-tree-sparrow",
    name: "Eurasian Tree Sparrow",
    scientificName: "Passer montanus",
    family: "Sparrow",
    category: "birds",
    regions: ["europe", "east_asia", "south_asia"],
  },
  {
    id: "sp-american-goldfinch",
    name: "American Goldfinch",
    scientificName: "Spinus tristis",
    family: "Finch",
    category: "birds",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-house-finch",
    name: "House Finch",
    scientificName: "Haemorhous mexicanus",
    family: "Finch",
    category: "birds",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-european-goldfinch",
    name: "European Goldfinch",
    scientificName: "Carduelis carduelis",
    family: "Finch",
    category: "birds",
    regions: ["europe", "mena", "oceania"],
  },
  {
    id: "sp-northern-cardinal",
    name: "Northern Cardinal",
    scientificName: "Cardinalis cardinalis",
    family: "Cardinal",
    category: "birds",
    regions: ["na_east", "na_west"],
  },
  {
    id: "sp-black-capped-chickadee",
    name: "Black-capped Chickadee",
    scientificName: "Poecile atricapillus",
    family: "Chickadee",
    category: "birds",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-eurasian-blue-tit",
    name: "Eurasian Blue Tit",
    scientificName: "Cyanistes caeruleus",
    family: "Chickadee",
    category: "birds",
    regions: ["europe", "mena"],
  },
  {
    id: "sp-great-tit",
    name: "Great Tit",
    scientificName: "Parus major",
    family: "Chickadee",
    category: "birds",
    regions: ["europe", "east_asia", "south_asia", "mena"],
  },
  {
    id: "sp-japanese-tit",
    name: "Japanese Tit",
    scientificName: "Parus minor",
    family: "Chickadee",
    category: "birds",
    regions: ["east_asia"],
  },
  {
    id: "sp-common-raven",
    name: "Common Raven",
    scientificName: "Corvus corax",
    family: "Crow",
    category: "birds",
    regions: ["na_west", "na_east", "europe", "east_asia", "mena", "arctic"],
  },
  {
    id: "sp-american-crow",
    name: "American Crow",
    scientificName: "Corvus brachyrhynchos",
    family: "Crow",
    category: "birds",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-large-billed-crow",
    name: "Large-billed Crow",
    scientificName: "Corvus macrorhynchos",
    family: "Crow",
    category: "birds",
    regions: ["east_asia", "south_asia"],
  },
  {
    id: "sp-blue-jay",
    name: "Blue Jay",
    scientificName: "Cyanocitta cristata",
    family: "Jay",
    category: "birds",
    regions: ["na_east"],
  },
  {
    id: "sp-stellers-jay",
    name: "Steller's Jay",
    scientificName: "Cyanocitta stelleri",
    family: "Jay",
    category: "birds",
    regions: ["na_west", "neotropics"],
  },
  {
    id: "sp-california-scrub-jay",
    name: "California Scrub-Jay",
    scientificName: "Aphelocoma californica",
    family: "Jay",
    category: "birds",
    regions: ["na_west"],
  },
  {
    id: "sp-eurasian-jay",
    name: "Eurasian Jay",
    scientificName: "Garrulus glandarius",
    family: "Jay",
    category: "birds",
    regions: ["europe", "east_asia", "south_asia", "mena"],
  },
  {
    id: "sp-black-billed-magpie",
    name: "Black-billed Magpie",
    scientificName: "Pica hudsonia",
    family: "Magpie",
    category: "birds",
    regions: ["na_west"],
  },
  {
    id: "sp-eurasian-magpie",
    name: "Eurasian Magpie",
    scientificName: "Pica pica",
    family: "Magpie",
    category: "birds",
    regions: ["europe", "east_asia", "mena"],
  },
  {
    id: "sp-australian-magpie",
    name: "Australian Magpie",
    scientificName: "Gymnorhina tibicen",
    family: "Magpie",
    category: "birds",
    regions: ["oceania"],
  },
  {
    id: "sp-mourning-dove",
    name: "Mourning Dove",
    scientificName: "Zenaida macroura",
    family: "Dove",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-rock-pigeon",
    name: "Rock Pigeon",
    scientificName: "Columba livia",
    family: "Dove",
    category: "birds",
    regions: ALL_NON_POLAR,
  },

  // ---------- PARROTS, PENGUINS, WADERS, SEABIRDS, CRANES, EXOTICS ----------
  {
    id: "sp-scarlet-macaw",
    name: "Scarlet Macaw",
    scientificName: "Ara macao",
    family: "Parrot",
    category: "birds",
    regions: ["neotropics"],
  },
  {
    id: "sp-sulphur-crested-cockatoo",
    name: "Sulphur-crested Cockatoo",
    scientificName: "Cacatua galerita",
    family: "Parrot",
    category: "birds",
    regions: ["oceania"],
  },
  {
    id: "sp-rainbow-lorikeet",
    name: "Rainbow Lorikeet",
    scientificName: "Trichoglossus moluccanus",
    family: "Parrot",
    category: "birds",
    regions: ["oceania"],
  },
  {
    id: "sp-emperor-penguin",
    name: "Emperor Penguin",
    scientificName: "Aptenodytes forsteri",
    family: "Penguin",
    category: "birds",
    regions: ["antarctic"],
  },
  {
    id: "sp-king-penguin",
    name: "King Penguin",
    scientificName: "Aptenodytes patagonicus",
    family: "Penguin",
    category: "birds",
    regions: ["antarctic", "neotropics"],
  },
  {
    id: "sp-gentoo-penguin",
    name: "Gentoo Penguin",
    scientificName: "Pygoscelis papua",
    family: "Penguin",
    category: "birds",
    regions: ["antarctic", "neotropics"],
  },
  {
    id: "sp-african-penguin",
    name: "African Penguin",
    scientificName: "Spheniscus demersus",
    family: "Penguin",
    category: "birds",
    regions: ["africa"],
  },
  {
    id: "sp-greater-flamingo",
    name: "Greater Flamingo",
    scientificName: "Phoenicopterus roseus",
    family: "Flamingo",
    category: "birds",
    regions: ["europe", "africa", "south_asia", "mena"],
  },
  {
    id: "sp-american-flamingo",
    name: "American Flamingo",
    scientificName: "Phoenicopterus ruber",
    family: "Flamingo",
    category: "birds",
    regions: ["neotropics", "na_east"],
  },
  {
    id: "sp-brown-pelican",
    name: "Brown Pelican",
    scientificName: "Pelecanus occidentalis",
    family: "Pelican",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-american-white-pelican",
    name: "American White Pelican",
    scientificName: "Pelecanus erythrorhynchos",
    family: "Pelican",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-australian-pelican",
    name: "Australian Pelican",
    scientificName: "Pelecanus conspicillatus",
    family: "Pelican",
    category: "birds",
    regions: ["oceania"],
  },
  {
    id: "sp-double-crested-cormorant",
    name: "Double-crested Cormorant",
    scientificName: "Nannopterum auritum",
    family: "Cormorant",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-great-cormorant",
    name: "Great Cormorant",
    scientificName: "Phalacrocorax carbo",
    family: "Cormorant",
    category: "birds",
    regions: ["europe", "east_asia", "south_asia", "africa", "oceania", "na_east"],
  },
  {
    id: "sp-sanderling",
    name: "Sanderling",
    scientificName: "Calidris alba",
    family: "Sandpiper",
    category: "birds",
    regions: ALL_NON_POLAR,
  },
  {
    id: "sp-spotted-sandpiper",
    name: "Spotted Sandpiper",
    scientificName: "Actitis macularius",
    family: "Sandpiper",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-killdeer",
    name: "Killdeer",
    scientificName: "Charadrius vociferus",
    family: "Plover",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-snowy-plover",
    name: "Snowy Plover",
    scientificName: "Anarhynchus nivosus",
    family: "Plover",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-arctic-tern",
    name: "Arctic Tern",
    scientificName: "Sterna paradisaea",
    family: "Tern",
    category: "birds",
    regions: ["arctic", "antarctic", "europe", "na_west", "na_east"],
  },
  {
    id: "sp-common-tern",
    name: "Common Tern",
    scientificName: "Sterna hirundo",
    family: "Tern",
    category: "birds",
    regions: ALL_NON_POLAR,
  },
  {
    id: "sp-red-crowned-crane",
    name: "Red-crowned Crane",
    scientificName: "Grus japonensis",
    family: "Crane",
    category: "birds",
    regions: ["east_asia"],
  },
  {
    id: "sp-sandhill-crane",
    name: "Sandhill Crane",
    scientificName: "Antigone canadensis",
    family: "Crane",
    category: "birds",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-common-crane",
    name: "Common Crane",
    scientificName: "Grus grus",
    family: "Crane",
    category: "birds",
    regions: ["europe", "africa", "south_asia", "east_asia"],
  },
  {
    id: "sp-white-stork",
    name: "White Stork",
    scientificName: "Ciconia ciconia",
    family: "Stork",
    category: "birds",
    regions: ["europe", "africa", "mena"],
  },
  {
    id: "sp-wood-stork",
    name: "Wood Stork",
    scientificName: "Mycteria americana",
    family: "Stork",
    category: "birds",
    regions: ["na_east", "neotropics"],
  },
  {
    id: "sp-barn-swallow",
    name: "Barn Swallow",
    scientificName: "Hirundo rustica",
    family: "Swallow",
    category: "birds",
    regions: ALL_NON_POLAR,
  },
  {
    id: "sp-tree-swallow",
    name: "Tree Swallow",
    scientificName: "Tachycineta bicolor",
    family: "Swallow",
    category: "birds",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-carolina-wren",
    name: "Carolina Wren",
    scientificName: "Thryothorus ludovicianus",
    family: "Wren",
    category: "birds",
    regions: ["na_east"],
  },
  {
    id: "sp-eurasian-wren",
    name: "Eurasian Wren",
    scientificName: "Troglodytes troglodytes",
    family: "Wren",
    category: "birds",
    regions: ["europe", "east_asia", "mena"],
  },
  {
    id: "sp-atlantic-puffin",
    name: "Atlantic Puffin",
    scientificName: "Fratercula arctica",
    family: "Puffin",
    category: "birds",
    regions: ["europe", "na_east", "arctic"],
  },
  {
    id: "sp-tufted-puffin",
    name: "Tufted Puffin",
    scientificName: "Fratercula cirrhata",
    family: "Puffin",
    category: "birds",
    regions: ["na_west", "east_asia", "arctic"],
  },
  {
    id: "sp-ring-necked-pheasant",
    name: "Ring-necked Pheasant",
    scientificName: "Phasianus colchicus",
    family: "Pheasant",
    category: "birds",
    regions: ["east_asia", "europe", "na_west", "na_east"],
  },
  {
    id: "sp-california-quail",
    name: "California Quail",
    scientificName: "Callipepla californica",
    family: "Pheasant",
    category: "birds",
    regions: ["na_west", "oceania"],
  },
  {
    id: "sp-indian-peafowl",
    name: "Indian Peafowl",
    scientificName: "Pavo cristatus",
    family: "Peafowl",
    category: "birds",
    regions: ["south_asia"],
  },
  {
    id: "sp-keel-billed-toucan",
    name: "Keel-billed Toucan",
    scientificName: "Ramphastos sulfuratus",
    family: "Toucan",
    category: "birds",
    regions: ["neotropics"],
  },
  {
    id: "sp-toco-toucan",
    name: "Toco Toucan",
    scientificName: "Ramphastos toco",
    family: "Toucan",
    category: "birds",
    regions: ["neotropics"],
  },
  {
    id: "sp-wandering-albatross",
    name: "Wandering Albatross",
    scientificName: "Diomedea exulans",
    family: "Albatross",
    category: "birds",
    regions: ["antarctic", "oceania", "neotropics", "africa"],
  },
  {
    id: "sp-laysan-albatross",
    name: "Laysan Albatross",
    scientificName: "Phoebastria immutabilis",
    family: "Albatross",
    category: "birds",
    regions: ["oceania", "na_west", "east_asia"],
  },

  // ---------- ANIMALS: DEER, ELK, MOOSE, BEARS ----------
  {
    id: "sp-white-tailed-deer",
    name: "White-tailed Deer",
    scientificName: "Odocoileus virginianus",
    family: "Deer",
    category: "animals",
    regions: ["na_east", "na_west", "neotropics"],
  },
  {
    id: "sp-mule-deer",
    name: "Mule Deer",
    scientificName: "Odocoileus hemionus",
    family: "Deer",
    category: "animals",
    regions: ["na_west"],
  },
  {
    id: "sp-sika-deer",
    name: "Sika Deer",
    scientificName: "Cervus nippon",
    family: "Deer",
    category: "animals",
    regions: ["east_asia", "europe"],
  },
  {
    id: "sp-red-deer",
    name: "Red Deer",
    scientificName: "Cervus elaphus",
    family: "Deer",
    category: "animals",
    regions: ["europe", "mena", "oceania"],
  },
  {
    id: "sp-spotted-deer",
    name: "Chital Deer",
    scientificName: "Axis axis",
    family: "Deer",
    category: "animals",
    regions: ["south_asia"],
  },
  {
    id: "sp-reindeer",
    name: "Reindeer",
    scientificName: "Rangifer tarandus",
    family: "Deer",
    category: "animals",
    regions: ["arctic", "europe", "na_west", "na_east"],
  },
  {
    id: "sp-rocky-mountain-elk",
    name: "Rocky Mountain Elk",
    scientificName: "Cervus canadensis",
    family: "Elk",
    category: "animals",
    regions: ["na_west", "na_east", "east_asia"],
  },
  {
    id: "sp-moose",
    name: "Moose",
    scientificName: "Alces alces",
    family: "Moose",
    category: "animals",
    regions: ["na_west", "na_east", "europe", "arctic"],
  },
  {
    id: "sp-grizzly-bear",
    name: "Grizzly Bear",
    scientificName: "Ursus arctos horribilis",
    family: "Bear",
    category: "animals",
    regions: ["na_west", "arctic"],
  },
  {
    id: "sp-brown-bear",
    name: "Brown Bear",
    scientificName: "Ursus arctos",
    family: "Bear",
    category: "animals",
    regions: ["europe", "east_asia", "na_west", "arctic"],
  },
  {
    id: "sp-american-black-bear",
    name: "American Black Bear",
    scientificName: "Ursus americanus",
    family: "Bear",
    category: "animals",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-polar-bear",
    name: "Polar Bear",
    scientificName: "Ursus maritimus",
    family: "Bear",
    category: "animals",
    regions: ["arctic", "na_east", "na_west"],
  },
  {
    id: "sp-giant-panda",
    name: "Giant Panda",
    scientificName: "Ailuropoda melanoleuca",
    family: "Bear",
    category: "animals",
    regions: ["east_asia"],
  },

  // ---------- CANIDS & BIG CATS ----------
  {
    id: "sp-gray-wolf",
    name: "Gray Wolf",
    scientificName: "Canis lupus",
    family: "Wolf",
    category: "animals",
    regions: ["na_west", "na_east", "europe", "east_asia", "arctic", "mena"],
  },
  {
    id: "sp-red-fox",
    name: "Red Fox",
    scientificName: "Vulpes vulpes",
    family: "Fox",
    category: "animals",
    regions: ["na_west", "na_east", "europe", "east_asia", "mena", "oceania"],
  },
  {
    id: "sp-arctic-fox",
    name: "Arctic Fox",
    scientificName: "Vulpes lagopus",
    family: "Fox",
    category: "animals",
    regions: ["arctic", "europe", "na_west", "na_east"],
  },
  {
    id: "sp-fennec-fox",
    name: "Fennec Fox",
    scientificName: "Vulpes zerda",
    family: "Fox",
    category: "animals",
    regions: ["mena", "africa"],
  },
  {
    id: "sp-gray-fox",
    name: "Gray Fox",
    scientificName: "Urocyon cinereoargenteus",
    family: "Fox",
    category: "animals",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-coyote",
    name: "Coyote",
    scientificName: "Canis latrans",
    family: "Coyote",
    category: "animals",
    regions: ["na_west", "na_east", "neotropics"],
  },
  {
    id: "sp-african-lion",
    name: "African Lion",
    scientificName: "Panthera leo",
    family: "Lion",
    category: "animals",
    regions: ["africa", "south_asia"],
  },
  {
    id: "sp-bengal-tiger",
    name: "Bengal Tiger",
    scientificName: "Panthera tigris tigris",
    family: "Tiger",
    category: "animals",
    regions: ["south_asia"],
  },
  {
    id: "sp-siberian-tiger",
    name: "Siberian Tiger",
    scientificName: "Panthera tigris altaica",
    family: "Tiger",
    category: "animals",
    regions: ["east_asia"],
  },
  {
    id: "sp-african-leopard",
    name: "African Leopard",
    scientificName: "Panthera pardus",
    family: "Leopard",
    category: "animals",
    regions: ["africa", "south_asia", "mena"],
  },
  {
    id: "sp-snow-leopard",
    name: "Snow Leopard",
    scientificName: "Panthera uncia",
    family: "Leopard",
    category: "animals",
    regions: ["south_asia", "east_asia", "mena"],
  },
  {
    id: "sp-cheetah",
    name: "Cheetah",
    scientificName: "Acinonyx jubatus",
    family: "Cheetah",
    category: "animals",
    regions: ["africa", "mena"],
  },
  {
    id: "sp-jaguar",
    name: "Jaguar",
    scientificName: "Panthera onca",
    family: "Jaguar",
    category: "animals",
    regions: ["neotropics"],
  },
  {
    id: "sp-mountain-lion",
    name: "Mountain Lion",
    scientificName: "Puma concolor",
    family: "Cougar",
    category: "animals",
    regions: ["na_west", "na_east", "neotropics"],
  },

  // ---------- SAFARI, BOVIDS & PRIMATES ----------
  {
    id: "sp-african-bush-elephant",
    name: "African Bush Elephant",
    scientificName: "Loxodonta africana",
    family: "Elephant",
    category: "animals",
    regions: ["africa"],
  },
  {
    id: "sp-asian-elephant",
    name: "Asian Elephant",
    scientificName: "Elephas maximus",
    family: "Elephant",
    category: "animals",
    regions: ["south_asia", "east_asia"],
  },
  {
    id: "sp-reticulated-giraffe",
    name: "Reticulated Giraffe",
    scientificName: "Giraffa reticulata",
    family: "Giraffe",
    category: "animals",
    regions: ["africa"],
  },
  {
    id: "sp-masai-giraffe",
    name: "Masai Giraffe",
    scientificName: "Giraffa tippelskirchi",
    family: "Giraffe",
    category: "animals",
    regions: ["africa"],
  },
  {
    id: "sp-plains-zebra",
    name: "Plains Zebra",
    scientificName: "Equus quagga",
    family: "Zebra",
    category: "animals",
    regions: ["africa"],
  },
  {
    id: "sp-grevys-zebra",
    name: "Grevy's Zebra",
    scientificName: "Equus grevyi",
    family: "Zebra",
    category: "animals",
    regions: ["africa"],
  },
  {
    id: "sp-white-rhinoceros",
    name: "White Rhinoceros",
    scientificName: "Ceratotherium simum",
    family: "Rhinoceros",
    category: "animals",
    regions: ["africa"],
  },
  {
    id: "sp-black-rhinoceros",
    name: "Black Rhinoceros",
    scientificName: "Diceros bicornis",
    family: "Rhinoceros",
    category: "animals",
    regions: ["africa"],
  },
  {
    id: "sp-indian-rhinoceros",
    name: "Indian Rhinoceros",
    scientificName: "Rhinoceros unicornis",
    family: "Rhinoceros",
    category: "animals",
    regions: ["south_asia"],
  },
  {
    id: "sp-hippopotamus",
    name: "Hippopotamus",
    scientificName: "Hippopotamus amphibius",
    family: "Hippopotamus",
    category: "animals",
    regions: ["africa"],
  },
  {
    id: "sp-american-bison",
    name: "American Bison",
    scientificName: "Bison bison",
    family: "Bison",
    category: "animals",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-african-buffalo",
    name: "African Buffalo",
    scientificName: "Syncerus caffer",
    family: "Bison",
    category: "animals",
    regions: ["africa"],
  },
  {
    id: "sp-impala",
    name: "Impala",
    scientificName: "Aepyceros melampus",
    family: "Antelope",
    category: "animals",
    regions: ["africa"],
  },
  {
    id: "sp-thompsons-gazelle",
    name: "Thomson's Gazelle",
    scientificName: "Eudorcas thomsonii",
    family: "Antelope",
    category: "animals",
    regions: ["africa"],
  },
  {
    id: "sp-pronghorn",
    name: "Pronghorn",
    scientificName: "Antilocapra americana",
    family: "Antelope",
    category: "animals",
    regions: ["na_west"],
  },
  {
    id: "sp-wildebeest",
    name: "Blue Wildebeest",
    scientificName: "Connochaetes taurinus",
    family: "Antelope",
    category: "animals",
    regions: ["africa"],
  },
  {
    id: "sp-japanese-macaque",
    name: "Japanese Macaque",
    scientificName: "Macaca fuscata",
    family: "Monkey",
    category: "animals",
    regions: ["east_asia"],
  },
  {
    id: "sp-rhesus-macaque",
    name: "Rhesus Macaque",
    scientificName: "Macaca mulatta",
    family: "Monkey",
    category: "animals",
    regions: ["south_asia", "east_asia"],
  },
  {
    id: "sp-capuchin-monkey",
    name: "White-faced Capuchin",
    scientificName: "Cebus imitator",
    family: "Monkey",
    category: "animals",
    regions: ["neotropics"],
  },
  {
    id: "sp-howler-monkey",
    name: "Mantled Howler Monkey",
    scientificName: "Alouatta palliata",
    family: "Monkey",
    category: "animals",
    regions: ["neotropics"],
  },
  {
    id: "sp-olive-baboon",
    name: "Olive Baboon",
    scientificName: "Papio anubis",
    family: "Monkey",
    category: "animals",
    regions: ["africa"],
  },
  {
    id: "sp-mountain-gorilla",
    name: "Mountain Gorilla",
    scientificName: "Gorilla beringei beringei",
    family: "Ape",
    category: "animals",
    regions: ["africa"],
  },
  {
    id: "sp-chimpanzee",
    name: "Chimpanzee",
    scientificName: "Pan troglodytes",
    family: "Ape",
    category: "animals",
    regions: ["africa"],
  },
  {
    id: "sp-bornean-orangutan",
    name: "Bornean Orangutan",
    scientificName: "Pongo pygmaeus",
    family: "Ape",
    category: "animals",
    regions: ["south_asia"],
  },

  // ---------- SMALL MAMMALS, MARINE, REPTILES, MARSUPIALS, INSECTS ----------
  {
    id: "sp-eastern-gray-squirrel",
    name: "Eastern Gray Squirrel",
    scientificName: "Sciurus carolinensis",
    family: "Squirrel",
    category: "animals",
    regions: ["na_east", "europe"],
  },
  {
    id: "sp-eurasian-red-squirrel",
    name: "Eurasian Red Squirrel",
    scientificName: "Sciurus vulgaris",
    family: "Squirrel",
    category: "animals",
    regions: ["europe", "east_asia"],
  },
  {
    id: "sp-california-ground-squirrel",
    name: "California Ground Squirrel",
    scientificName: "Otospermophilus beecheyi",
    family: "Squirrel",
    category: "animals",
    regions: ["na_west"],
  },
  {
    id: "sp-eastern-cottontail",
    name: "Eastern Cottontail",
    scientificName: "Sylvilagus floridanus",
    family: "Rabbit",
    category: "animals",
    regions: ["na_east", "na_west", "neotropics"],
  },
  {
    id: "sp-snowshoe-hare",
    name: "Snowshoe Hare",
    scientificName: "Lepus americanus",
    family: "Rabbit",
    category: "animals",
    regions: ["na_west", "na_east", "arctic"],
  },
  {
    id: "sp-european-rabbit",
    name: "European Rabbit",
    scientificName: "Oryctolagus cuniculus",
    family: "Rabbit",
    category: "animals",
    regions: ["europe", "oceania"],
  },
  {
    id: "sp-raccoon",
    name: "Common Raccoon",
    scientificName: "Procyon lotor",
    family: "Raccoon",
    category: "animals",
    regions: ["na_west", "na_east", "neotropics", "europe", "east_asia"],
  },
  {
    id: "sp-sea-otter",
    name: "Sea Otter",
    scientificName: "Enhydra lutris",
    family: "Otter",
    category: "animals",
    regions: ["na_west", "east_asia", "arctic"],
  },
  {
    id: "sp-north-american-river-otter",
    name: "North American River Otter",
    scientificName: "Lontra canadensis",
    family: "Otter",
    category: "animals",
    regions: ["na_west", "na_east"],
  },
  {
    id: "sp-eurasian-otter",
    name: "Eurasian Otter",
    scientificName: "Lutra lutra",
    family: "Otter",
    category: "animals",
    regions: ["europe", "east_asia", "south_asia", "mena"],
  },
  {
    id: "sp-harbor-seal",
    name: "Harbor Seal",
    scientificName: "Phoca vitulina",
    family: "Seal",
    category: "animals",
    regions: ["na_west", "na_east", "europe", "east_asia", "arctic"],
  },
  {
    id: "sp-california-sea-lion",
    name: "California Sea Lion",
    scientificName: "Zalophus californianus",
    family: "Seal",
    category: "animals",
    regions: ["na_west", "neotropics"],
  },
  {
    id: "sp-northern-elephant-seal",
    name: "Northern Elephant Seal",
    scientificName: "Mirounga angustirostris",
    family: "Seal",
    category: "animals",
    regions: ["na_west"],
  },
  {
    id: "sp-humpback-whale",
    name: "Humpback Whale",
    scientificName: "Megaptera novaeangliae",
    family: "Whale",
    category: "animals",
    regions: [...ALL_NON_POLAR, "arctic", "antarctic"],
  },
  {
    id: "sp-orca",
    name: "Orca",
    scientificName: "Orcinus orca",
    family: "Whale",
    category: "animals",
    regions: [...ALL_NON_POLAR, "arctic", "antarctic"],
  },
  {
    id: "sp-blue-whale",
    name: "Blue Whale",
    scientificName: "Balaenoptera musculus",
    family: "Whale",
    category: "animals",
    regions: [...ALL_NON_POLAR, "antarctic"],
  },
  {
    id: "sp-bottlenose-dolphin",
    name: "Bottlenose Dolphin",
    scientificName: "Tursiops truncatus",
    family: "Dolphin",
    category: "animals",
    regions: ALL_NON_POLAR,
  },
  {
    id: "sp-green-sea-turtle",
    name: "Green Sea Turtle",
    scientificName: "Chelonia mydas",
    family: "Turtle",
    category: "animals",
    regions: ["na_west", "na_east", "neotropics", "oceania", "south_asia", "africa"],
  },
  {
    id: "sp-galapagos-tortoise",
    name: "Galapagos Giant Tortoise",
    scientificName: "Chelonoidis niger",
    family: "Turtle",
    category: "animals",
    regions: ["neotropics"],
  },
  {
    id: "sp-green-iguana",
    name: "Green Iguana",
    scientificName: "Iguana iguana",
    family: "Lizard",
    category: "animals",
    regions: ["neotropics", "na_east"],
  },
  {
    id: "sp-komodo-dragon",
    name: "Komodo Dragon",
    scientificName: "Varanus komodoensis",
    family: "Lizard",
    category: "animals",
    regions: ["south_asia"],
  },
  {
    id: "sp-marine-iguana",
    name: "Marine Iguana",
    scientificName: "Amblyrhynchus cristatus",
    family: "Lizard",
    category: "animals",
    regions: ["neotropics"],
  },
  {
    id: "sp-red-eyed-tree-frog",
    name: "Red-eyed Tree Frog",
    scientificName: "Agalychnis callidryas",
    family: "Frog",
    category: "animals",
    regions: ["neotropics"],
  },
  {
    id: "sp-red-kangaroo",
    name: "Red Kangaroo",
    scientificName: "Osphranter rufus",
    family: "Kangaroo",
    category: "animals",
    regions: ["oceania"],
  },
  {
    id: "sp-eastern-grey-kangaroo",
    name: "Eastern Grey Kangaroo",
    scientificName: "Macropus giganteus",
    family: "Kangaroo",
    category: "animals",
    regions: ["oceania"],
  },
  {
    id: "sp-koala",
    name: "Koala",
    scientificName: "Phascolarctos cinereus",
    family: "Koala",
    category: "animals",
    regions: ["oceania"],
  },
  {
    id: "sp-bighorn-sheep",
    name: "Bighorn Sheep",
    scientificName: "Ovis canadensis",
    family: "Sheep",
    category: "animals",
    regions: ["na_west"],
  },
  {
    id: "sp-mountain-goat",
    name: "Mountain Goat",
    scientificName: "Oreamnos americanus",
    family: "Sheep",
    category: "animals",
    regions: ["na_west"],
  },
  {
    id: "sp-monarch-butterfly",
    name: "Monarch Butterfly",
    scientificName: "Danaus plexippus",
    family: "Butterfly",
    category: "animals",
    regions: ["na_west", "na_east", "neotropics", "oceania"],
  },
  {
    id: "sp-blue-morpho",
    name: "Blue Morpho Butterfly",
    scientificName: "Morpho menelaus",
    family: "Butterfly",
    category: "animals",
    regions: ["neotropics"],
  },
];

export function buildSpeciesPrompts(entry: SpeciesEntry): string[] {
  return [
    `a wildlife photograph of a ${entry.name} (${entry.scientificName}), a ${entry.family.toLowerCase()}`,
    `a close-up nature photo of a ${entry.name}`,
  ];
}

// ============================================================================
// HIERARCHICAL GEOGRAPHY-INFORMED SCORING & STRICT FAMILY FALLBACK GATE
// ============================================================================

export interface SpeciesDecision {
  /** Active display/search tag: exact species name ONLY at extremely high confidence, else family name */
  label: string;
  /** Parent common family (e.g. "Warbler", "Gull", "Swan") */
  family: string;
  level: SpeciesLevel;
  confidence: number;
  geoRegionUsed: BioRegion | null;
}

// Calibrated to SigLIP's learned temperature (~exp(4.7) ≈ 110) so genuine 0.03–0.05 cosine leads
// produce crisp high posterior probabilities while close lookalikes (< 0.024 margin) stay in family fallback.
const FAMILY_SOFTMAX_SCALE = 75.0;
const SPECIES_SOFTMAX_SCALE = 95.0;

// Soft Bayesian geographic log-prior adjustments in SigLIP cosine space:
// - Native/regular range gets a gentle confirmation boost
// - Out-of-range lookalikes incur a strong penalty (still overridable by overwhelming visual evidence, e.g. zoos)
const GEO_IN_REGION_BOOST = 0.012;
const GEO_OUT_OF_REGION_PENALTY = -0.055;

// Strict "extremely high confidence" thresholds required to tag exact species name instead of family fallback
const MIN_FAMILY_RAW_COS = 0.055;
const MIN_FAMILY_PROB = 0.22;

const SPECIES_MIN_PROB = 0.84;
const SPECIES_MIN_PROB_MARGIN = 0.50;
const SPECIES_MIN_RAW_COS = 0.130;
const SPECIES_MIN_ADJ_COS_MARGIN = 0.024;

// Even stricter gate if the top visual match is outside the photo's known geography
const OUT_OF_REGION_MIN_PROB = 0.92;
const OUT_OF_REGION_MIN_RAW_COS = 0.165;
const OUT_OF_REGION_MIN_ADJ_COS_MARGIN = 0.030;

function softmax(values: number[], scale: number): number[] {
  if (values.length === 0) return [];
  let maxVal = -Infinity;
  for (const v of values) {
    const s = v * scale;
    if (s > maxVal) maxVal = s;
  }
  const exps = values.map((v) => Math.exp(v * scale - maxVal));
  const sum = exps.reduce((a, b) => a + b, 0) || 1;
  return exps.map((e) => e / sum);
}

/**
 * Hierarchical taxonomy decision engine:
 * 1. Identify the best Bird/Animal family using blended family + in-family species similarity.
 * 2. Score candidate species within that family with a Bayesian geographic prior (when geography is available).
 * 3. Promote to exact species name ONLY when confidence & runner-up margin are extremely high;
 *    otherwise cleanly fall back to the family label (e.g., "Warbler", "Gull", "Swan").
 */
export function decideSpeciesOrFamily(opts: {
  category: WildlifeCategory;
  familyCosScores: Record<string, number>;
  speciesCosScores: Array<{ entry: SpeciesEntry; cos: number }>;
  geoRegion: BioRegion | null;
}): SpeciesDecision | null {
  const { category, familyCosScores, speciesCosScores, geoRegion } = opts;
  const families = WILDLIFE_FAMILIES.filter((f) => f.category === category);
  if (families.length === 0) return null;

  // Group candidate species by family
  const speciesByFamily = new Map<string, Array<{ entry: SpeciesEntry; rawCos: number; adjCos: number; inRegion: boolean }>>();
  for (const item of speciesCosScores) {
    if (item.entry.category !== category) continue;
    const inRegion = geoRegion ? item.entry.regions.includes(geoRegion) : true;
    const geoAdj = geoRegion ? (inRegion ? GEO_IN_REGION_BOOST : GEO_OUT_OF_REGION_PENALTY) : 0;
    const adjCos = item.cos + geoAdj;
    let bucket = speciesByFamily.get(item.entry.family);
    if (!bucket) {
      bucket = [];
      speciesByFamily.set(item.entry.family, bucket);
    }
    bucket.push({ entry: item.entry, rawCos: item.cos, adjCos, inRegion });
  }

  // Step 1: Score all families in the category
  const blendedFamilyScores: number[] = [];
  const rawFamilyScores: number[] = [];
  for (const fam of families) {
    const famCos = familyCosScores[fam.label] ?? -1;
    const members = speciesByFamily.get(fam.label);
    let bestMemberCos = famCos;
    if (members && members.length > 0) {
      bestMemberCos = Math.max(...members.map((m) => m.adjCos));
    }
    rawFamilyScores.push(famCos);
    blendedFamilyScores.push(0.65 * famCos + 0.35 * bestMemberCos);
  }

  const familyProbs = softmax(blendedFamilyScores, FAMILY_SOFTMAX_SCALE);
  let bestFamIdx = 0;
  for (let i = 1; i < familyProbs.length; i++) {
    if (familyProbs[i] > familyProbs[bestFamIdx]) bestFamIdx = i;
  }

  const winningFamily = families[bestFamIdx];
  const winningFamilyProb = familyProbs[bestFamIdx];
  const winningFamilyRawCos = rawFamilyScores[bestFamIdx];

  const famMembers = speciesByFamily.get(winningFamily.label) ?? [];
  const bestMemberRawCos = famMembers.length > 0 ? Math.max(...famMembers.map((m) => m.rawCos)) : -1;
  const effectiveBestRawCos = Math.max(winningFamilyRawCos, bestMemberRawCos);

  // Reject very weak / unrecognizable wildlife frames instead of hallucinating a family
  if (effectiveBestRawCos < MIN_FAMILY_RAW_COS || winningFamilyProb < MIN_FAMILY_PROB) {
    return null;
  }

  // If no fine-grained species exist under this family (e.g., Domestic Cat/Dog/Horse/Snake), tag the family cleanly
  if (famMembers.length === 0) {
    return {
      label: winningFamily.label,
      family: winningFamily.label,
      level: "family",
      confidence: Math.min(0.99, Math.max(0.25, winningFamilyProb)),
      geoRegionUsed: geoRegion,
    };
  }

  // Step 2: Rank species within the winning family (using geography-adjusted scores)
  const ranked = [...famMembers].sort((a, b) => b.adjCos - a.adjCos);
  const top1 = ranked[0];

  // Single-species / monotypic family case (e.g., Osprey, Koala, Coyote, Hippopotamus)
  if (ranked.length === 1) {
    const sameNameAsFamily = top1.entry.name.toLowerCase() === winningFamily.label.toLowerCase();
    const regionAllows = !geoRegion || top1.inRegion || top1.rawCos >= OUT_OF_REGION_MIN_RAW_COS;
    const extremelyHigh =
      regionAllows &&
      winningFamilyProb >= (sameNameAsFamily ? 0.72 : 0.80) &&
      top1.rawCos >= (sameNameAsFamily ? 0.13 : 0.145);

    if (extremelyHigh) {
      return {
        label: top1.entry.name,
        family: winningFamily.label,
        level: "species",
        confidence: Math.min(0.99, winningFamilyProb),
        geoRegionUsed: geoRegion,
      };
    }
    return {
      label: winningFamily.label,
      family: winningFamily.label,
      level: "family",
      confidence: Math.min(0.99, Math.max(0.25, winningFamilyProb)),
      geoRegionUsed: geoRegion,
    };
  }

  // Multi-species family case (e.g., Warbler, Gull, Swan, Eagle, Owl, Deer, Bear, Fox)
  const spProbs = softmax(
    ranked.map((r) => r.adjCos),
    SPECIES_SOFTMAX_SCALE
  );
  const p1 = spProbs[0];
  const p2 = spProbs[1] ?? 0;
  const probMargin = p1 - p2;
  const adjCosMargin = top1.adjCos - ranked[1].adjCos;

  const isOutOfRegion = Boolean(geoRegion && !top1.inRegion);
  const meetsSpeciesBar = isOutOfRegion
    ? p1 >= OUT_OF_REGION_MIN_PROB &&
      probMargin >= SPECIES_MIN_PROB_MARGIN &&
      top1.rawCos >= OUT_OF_REGION_MIN_RAW_COS &&
      adjCosMargin >= OUT_OF_REGION_MIN_ADJ_COS_MARGIN
    : p1 >= SPECIES_MIN_PROB &&
      probMargin >= SPECIES_MIN_PROB_MARGIN &&
      top1.rawCos >= SPECIES_MIN_RAW_COS &&
      adjCosMargin >= SPECIES_MIN_ADJ_COS_MARGIN;

  if (meetsSpeciesBar) {
    return {
      label: top1.entry.name,
      family: winningFamily.label,
      level: "species",
      confidence: Math.min(0.99, Math.max(0.01, p1 * (0.5 + 0.5 * winningFamilyProb))),
      geoRegionUsed: geoRegion,
    };
  }

  // Fallback to common family name (e.g., "Warbler", "Gull", "Swan")
  return {
    label: winningFamily.label,
    family: winningFamily.label,
    level: "family",
    confidence: Math.min(0.98, Math.max(0.25, winningFamilyProb)),
    geoRegionUsed: geoRegion,
  };
}

// ============================================================================
// 60-SECOND WILDLIFE BURST SAMPLER (Birds & Animals Only)
// ============================================================================

export interface SpeciesBurstJob {
  burstKey: string;
  category: WildlifeCategory;
  sampleAsset: Asset;
  targetAssetIds: string[];
  burstSize: number;
  latestTimestampMs: number;
  geo: ResolvedGeography | null;
  inherited?: {
    speciesName: string | null;
    speciesFamily: string | null;
    speciesLevel: SpeciesLevel | null;
    confidence: number | null;
    geoRegion: string | null;
  };
}

export interface SpeciesBurstPlan {
  jobs: SpeciesBurstJob[];
  totalWildlifePhotos: number;
  alreadyScannedPhotos: number;
  pendingPhotos: number;
  mlSampleCount: number;
}

function logicalParentScope(filePath: string): string {
  const norm = filePath.replace(/\\/g, "/");
  const lastSlash = norm.lastIndexOf("/");
  if (lastSlash <= 0) return "";
  const parent = norm.slice(0, lastSlash);
  const prevSlash = parent.lastIndexOf("/");
  const leaf = (prevSlash >= 0 ? parent.slice(prevSlash + 1) : parent).toLowerCase();
  if ((leaf === "raw" || leaf === "jpeg" || leaf === "jpg") && prevSlash > 0) {
    return parent.slice(0, prevSlash).toLowerCase();
  }
  return parent.toLowerCase();
}

function parseAssetTimestampMs(asset: Asset): number | null {
  const candidates = [asset.capturedAt, asset.effectiveDate, asset.fileModifiedAt, asset.fileCreatedAt];
  for (const raw of candidates) {
    if (!raw) continue;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

function pickBestSample(members: Asset[]): Asset {
  if (members.length === 1) return members[0];
  const midIdx = Math.floor(members.length / 2);
  let bestHi: Asset | null = null;
  let bestHiDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < members.length; i++) {
    if (members[i].qualityTier === "hi") {
      const dist = Math.abs(i - midIdx);
      if (dist < bestHiDist) {
        bestHiDist = dist;
        bestHi = members[i];
      }
    }
  }
  return bestHi || members[midIdx];
}

export function buildSpeciesBurstPlan(
  assets: Asset[],
  options?: {
    forceRescan?: boolean;
    preserveUserOverrides?: boolean;
    windowMs?: number;
  }
): SpeciesBurstPlan {
  const forceRescan = options?.forceRescan ?? false;
  const preserveUserOverrides = options?.preserveUserOverrides ?? true;
  const windowMs = options?.windowMs ?? SUBJECT_BURST_WINDOW_MS;

  const wildlifeAssets = assets.filter(
    (a) =>
      !a.isTrashed &&
      a.mediaType !== "video" &&
      (a.subjectCategory === "birds" || a.subjectCategory === "animals")
  );
  const alreadyScannedPhotos = wildlifeAssets.filter((a) => Boolean(a.speciesScanned)).length;

  const scopedBuckets = new Map<string, Array<{ asset: Asset; ts: number }>>();
  const undated: Asset[] = [];

  for (const asset of wildlifeAssets) {
    const ts = parseAssetTimestampMs(asset);
    if (ts == null) {
      undated.push(asset);
      continue;
    }
    const scope = `${asset.subjectCategory}::${asset.folderId}::${logicalParentScope(asset.filePath)}::${(
      asset.exif?.cameraModel || ""
    )
      .trim()
      .toLowerCase()}`;
    let bucket = scopedBuckets.get(scope);
    if (!bucket) {
      bucket = [];
      scopedBuckets.set(scope, bucket);
    }
    bucket.push({ asset, ts });
  }

  const allClusters: Array<{ category: WildlifeCategory; members: Asset[]; latestTs: number }> = [];

  for (const bucket of scopedBuckets.values()) {
    bucket.sort((a, b) => {
      if (a.ts !== b.ts) return a.ts - b.ts;
      return a.asset.fileName < b.asset.fileName ? -1 : a.asset.fileName > b.asset.fileName ? 1 : 0;
    });

    let current: Asset[] = [];
    let prevTs = 0;

    for (const item of bucket) {
      if (current.length === 0) {
        current = [item.asset];
        prevTs = item.ts;
      } else if (item.ts - prevTs <= windowMs) {
        current.push(item.asset);
        prevTs = item.ts;
      } else {
        allClusters.push({
          category: current[0].subjectCategory as WildlifeCategory,
          members: current,
          latestTs: prevTs,
        });
        current = [item.asset];
        prevTs = item.ts;
      }
    }
    if (current.length > 0) {
      allClusters.push({
        category: current[0].subjectCategory as WildlifeCategory,
        members: current,
        latestTs: prevTs,
      });
    }
  }

  for (const a of undated) {
    allClusters.push({
      category: a.subjectCategory as WildlifeCategory,
      members: [a],
      latestTs: 0,
    });
  }

  allClusters.sort((a, b) => b.latestTs - a.latestTs);

  const jobs: SpeciesBurstJob[] = [];
  let pendingPhotos = 0;
  let mlSampleCount = 0;

  for (const cluster of allClusters) {
    const targets = cluster.members.filter((a) => {
      if (preserveUserOverrides && a.speciesSource === "user" && a.speciesName) {
        return false;
      }
      if (forceRescan) return true;
      return !a.speciesScanned;
    });

    if (targets.length === 0) continue;

    let inherited: SpeciesBurstJob["inherited"];
    if (!forceRescan) {
      const existing = cluster.members.find((a) => Boolean(a.speciesScanned && a.speciesName));
      if (existing) {
        inherited = {
          speciesName: existing.speciesName ?? null,
          speciesFamily: existing.speciesFamily ?? null,
          speciesLevel: existing.speciesLevel ?? null,
          confidence: existing.speciesConfidence ?? null,
          geoRegion: existing.speciesGeoRegion ?? null,
        };
      }
    }

    const sampleAsset = pickBestSample(forceRescan ? cluster.members : targets);
    const geo = resolveAssetGeography(sampleAsset, cluster.members);

    jobs.push({
      burstKey: `${sampleAsset.id}:${cluster.members.length}`,
      category: cluster.category,
      sampleAsset,
      targetAssetIds: targets.map((a) => a.id),
      burstSize: cluster.members.length,
      latestTimestampMs: cluster.latestTs,
      geo,
      inherited,
    });
    pendingPhotos += targets.length;
    if (!inherited) {
      mlSampleCount++;
    }
  }

  return {
    jobs,
    totalWildlifePhotos: wildlifeAssets.length,
    alreadyScannedPhotos,
    pendingPhotos,
    mlSampleCount,
  };
}
