/**
 * Generated Zero-DOM Schema Catalogs & Field Allowlists.
 *
 * Generated deterministically from `scripts/privacy_schema_contract.json` via
 * `python3 scripts/privacy_and_hygiene.py --write-js-catalogs` and verified in CI (`--check`).
 * Era-specific multi-wing `complexCatalog` maps live on `<era>_buildings.json` rather than
 * inside shared era-agnostic math modules.
 */

export const SCHEMA_VERSION = "1.0.0";

export const CITY_DIR_MAX_YEAR = 1926;

export const SANBORN_EDITION_YEARS = Object.freeze([1885, 1890, 1896, 1907]);

export const DEFAULT_SANBORN_YEAR_PRIORITY = Object.freeze([1890, 1896, 1885, 1907]);

export const SANBORN_UV_CURB_MARGIN = 0.08;

export const SANBORN_QUAD_QUALITIES = Object.freeze(["verified", "grid_template", "estimated"]);

export const SANBORN_POLYGON_VERTEX_RANGE = Object.freeze([3, 24]);

export const SANBORN_CUSTOM_BLOCK_ID_PATTERN = "^blk_sb_[a-z0-9_]{2,64}$";

export const SYNTHETIC_HOTSPOT_PROXY_SPECIAL_PATTERN = "^sp\\d{4}_hs_";

export const PINNED_BUILDING_ID_SUFFIX_PATTERN = "^\\d{4,}$";

export const PROVENANCE_BUILDING_ID_SUFFIX_PATTERN = "^p[0-9a-f]{10}$";

export const PROVENANCE_BUILDING_ID_HEX_LENGTH = 10;

export const ALLOWED_SANBORN_BLOCK_FACE_KEYS = Object.freeze(["n", "e", "s", "w"]);

export const SANBORN_CUSTOM_BLOCK_OPTIONAL_TEXT_FIELDS = Object.freeze(["sanbornBlock", "ward", "district", "splitFrom"]);

export const SANBORN_CUSTOM_BLOCK_TRUE_ONLY_FLAG_FIELDS = Object.freeze(["isBoxedInset"]);

export const DRAWN_BUILDING_RADIUS_PX_RANGE = Object.freeze([8, 80]);

export const MAX_SANBORN_DETAILS_ITEMS = 16;

export const MIN_POLYGON_VERTICES = 4;

export const MIN_BLOCK_POLYGON_VERTICES = 3;

export const MIN_BLOCK_POLYGON_AREA_PX2 = 50.0;

export const QUAD_NEAR_OVERFLOW_TOL = 0.03;

export const BLOCK_NEAR_EDGE_PAD_PX = 4.0;

export const DEFAULT_STREET_WIDTH_PX = 20.0;

export const UNNAMED_STREET_FALLBACK = "Unnamed Street";

export const SCHEMA_TYPOLOGY_CATALOG = Object.freeze({
  "c1": Object.freeze({ "nature": "1-Story Gabled Frame Cottage", "shortTitle": "Frame Cottage", "stories": 1 }),
  "s1": Object.freeze({ "nature": "1-Story Shotgun Cottage", "shortTitle": "Shotgun Cottage", "stories": 1 }),
  "o1": Object.freeze({ "nature": "1-Story Frame Outbuilding / Rear Cottage", "shortTitle": "Frame Cottage", "stories": 1 }),
  "v2f": Object.freeze({ "nature": "2-Story Frame Victorian Dwelling", "shortTitle": "2-Story Dwelling", "stories": 2 }),
  "v2b": Object.freeze({ "nature": "2-Story Brick & Frame Victorian Dwelling", "shortTitle": "2-Story Dwelling", "stories": 2 }),
  "cs2": Object.freeze({ "nature": "Corner Storefront & Dwelling", "shortTitle": "Corner Storefront", "stories": 2 }),
  "bc2": Object.freeze({ "nature": "2-Story Brick Commercial Storefront", "shortTitle": "Brick Commercial", "stories": 2 }),
  "bc3": Object.freeze({ "nature": "3-Story Brick Commercial Storefront", "shortTitle": "Brick Commercial", "stories": 3 }),
  "bc4": Object.freeze({ "nature": "4-Story Brick Commercial Storefront", "shortTitle": "Brick Commercial", "stories": 4 }),
  "bcc2": Object.freeze({ "nature": "2-Story Corner Brick Commercial Building", "shortTitle": "Brick Commercial", "stories": 2 }),
  "bcc3": Object.freeze({ "nature": "3-Story Corner Brick Commercial Building", "shortTitle": "Brick Commercial", "stories": 3 }),
  "bcc4": Object.freeze({ "nature": "4-Story Corner Brick Commercial Building", "shortTitle": "Brick Commercial", "stories": 4 }),
  "mc2": Object.freeze({ "nature": "2-Story Masonry Commercial Storefront", "shortTitle": "Masonry Commercial", "stories": 2 }),
  "mc3": Object.freeze({ "nature": "3-Story Masonry Commercial Storefront", "shortTitle": "Masonry Commercial", "stories": 3 }),
  "mc4": Object.freeze({ "nature": "4-Story Masonry Commercial Storefront", "shortTitle": "Masonry Commercial", "stories": 4 }),
  "mcc2": Object.freeze({ "nature": "2-Story Corner Masonry Commercial Building", "shortTitle": "Masonry Commercial", "stories": 2 }),
  "mcc3": Object.freeze({ "nature": "3-Story Corner Masonry Commercial Building", "shortTitle": "Masonry Commercial", "stories": 3 }),
  "mcc4": Object.freeze({ "nature": "4-Story Corner Masonry Commercial Building", "shortTitle": "Masonry Commercial", "stories": 4 }),
  "ind2": Object.freeze({ "nature": "1891 Rail / Bayou Industrial Warehouse or Mill", "shortTitle": "Industrial Warehouse or Mill", "stories": 2 }),
  "ind1": Object.freeze({ "nature": "1891 Bayou / Rail Outbuilding or Shed", "shortTitle": "Bayou / Rail Shed", "stories": 1 }),
  "sd1f": Object.freeze({ "nature": "1-Story Frame Dwelling (Sanborn Yellow)", "shortTitle": "1-Story Frame Dwelling", "stories": 1 }),
  "sd2f": Object.freeze({ "nature": "2-Story Frame Dwelling (Sanborn Yellow)", "shortTitle": "2-Story Frame Dwelling", "stories": 2 }),
  "sd1b": Object.freeze({ "nature": "1-Story Brick Dwelling (Sanborn Pink)", "shortTitle": "1-Story Brick Dwelling", "stories": 1 }),
  "sd2b": Object.freeze({ "nature": "2-Story Brick Dwelling (Sanborn Pink)", "shortTitle": "2-Story Brick Dwelling", "stories": 2 }),
  "sf1": Object.freeze({ "nature": "1-Story Frame Commercial Storefront (Sanborn Yellow)", "shortTitle": "Frame Storefront", "stories": 1 }),
  "sf2": Object.freeze({ "nature": "2-Story Frame Storefront & Dwelling (Sanborn Yellow)", "shortTitle": "Frame Storefront", "stories": 2 }),
  "si1": Object.freeze({ "nature": "1-Story Brick Industrial Shop (Sanborn Pink)", "shortTitle": "Brick Industrial Shop", "stories": 1 }),
  "si2": Object.freeze({ "nature": "2-Story Brick Factory or Mill (Sanborn Pink)", "shortTitle": "Brick Factory or Mill", "stories": 2 }),
  "sif1": Object.freeze({ "nature": "1-Story Frame Mill or Industrial Shed (Sanborn Yellow)", "shortTitle": "Frame Industrial Shed", "stories": 1 }),
  "sis1": Object.freeze({ "nature": "1-Story Iron-Clad or Stone Warehouse (Sanborn Slate)", "shortTitle": "Iron-Clad Warehouse", "stories": 1 }),
});

export const SCHEMA_OCCUPANCY_CATALOG = Object.freeze({
  "ms": Object.freeze({ "shortTitle": "Machine Shop", "nature": "Sanborn Occupancy: Machine Shop" }),
  "fd": Object.freeze({ "shortTitle": "Foundry", "nature": "Sanborn Occupancy: Iron & Brass Foundry" }),
  "bs": Object.freeze({ "shortTitle": "Blacksmith Shop", "nature": "Sanborn Occupancy: Blacksmith & Forge Shop" }),
  "blr": Object.freeze({ "shortTitle": "Boiler & Engine Room", "nature": "Sanborn Occupancy: Steam Boiler & Engine Room" }),
  "bsh": Object.freeze({ "shortTitle": "Boiler Shop", "nature": "Sanborn Occupancy: Boiler & Sheet-Iron Shop" }),
  "pat": Object.freeze({ "shortTitle": "Pattern Shop & Storage", "nature": "Sanborn Occupancy: Pattern Shop & Storage" }),
  "cln": Object.freeze({ "shortTitle": "Cleaning & Casting Room", "nature": "Sanborn Occupancy: Foundry Cleaning & Storage Room" }),
  "off": Object.freeze({ "shortTitle": "Office", "nature": "Sanborn Occupancy: Business / Yard Office" }),
  "pm": Object.freeze({ "shortTitle": "Planing Mill", "nature": "Sanborn Occupancy: Steam Planing Mill" }),
  "saw": Object.freeze({ "shortTitle": "Saw & Shingle Mill", "nature": "Sanborn Occupancy: Steam Saw & Shingle Mill" }),
  "sash": Object.freeze({ "shortTitle": "Sash, Door & Blind Factory", "nature": "Sanborn Occupancy: Sash, Door & Blind Factory" }),
  "lbr": Object.freeze({ "shortTitle": "Lumber Shed & Yard", "nature": "Sanborn Occupancy: Dressed Lumber Shed & Yard" }),
  "wh": Object.freeze({ "shortTitle": "Warehouse", "nature": "Sanborn Occupancy: Storage Warehouse" }),
  "frt": Object.freeze({ "shortTitle": "Freight Depot", "nature": "Sanborn Occupancy: Railroad Freight Depot" }),
  "psg": Object.freeze({ "shortTitle": "Passenger Depot", "nature": "Sanborn Occupancy: Railroad Passenger Station" }),
  "cb": Object.freeze({ "shortTitle": "Car House & Repair Shop", "nature": "Sanborn Occupancy: Car House & Coach Repair Shop" }),
  "pnt_rr": Object.freeze({ "shortTitle": "Paint & Coach Shop", "nature": "Sanborn Occupancy: Railroad Paint & Car Shop" }),
  "rh": Object.freeze({ "shortTitle": "Roundhouse", "nature": "Sanborn Occupancy: Locomotive Roundhouse" }),
  "trn": Object.freeze({ "shortTitle": "Turntable & Yard Shop", "nature": "Sanborn Occupancy: Railroad Yard & Shop Annex" }),
  "cmp": Object.freeze({ "shortTitle": "Cotton Compress", "nature": "Sanborn Occupancy: Steam Cotton Compress" }),
  "cs": Object.freeze({ "shortTitle": "Cotton Shed & Platform", "nature": "Sanborn Occupancy: Cotton Warehouse & Platform" }),
  "gin": Object.freeze({ "shortTitle": "Cotton Gin", "nature": "Sanborn Occupancy: Steam Cotton Gin" }),
  "oil": Object.freeze({ "shortTitle": "Cottonseed Oil Mill", "nature": "Sanborn Occupancy: Cottonseed Oil Mill & Refinery" }),
  "ice": Object.freeze({ "shortTitle": "Ice Factory & Cold Storage", "nature": "Sanborn Occupancy: Artesian Ice Factory & Vaults" }),
  "brw": Object.freeze({ "shortTitle": "Brewery & Bottling Works", "nature": "Sanborn Occupancy: Brewery, Beer Depot & Bottling" }),
  "soap": Object.freeze({ "shortTitle": "Soap & Candle Factory", "nature": "Sanborn Occupancy: Soap & Manufacturing Works" }),
  "brk": Object.freeze({ "shortTitle": "Brick & Tile Works", "nature": "Sanborn Occupancy: Brick Yard & Kiln Sheds" }),
  "utl": Object.freeze({ "shortTitle": "Water, Gas or Electric Works", "nature": "Sanborn Occupancy: Utility Pumping, Gas or Electric Plant" }),
  "grn": Object.freeze({ "shortTitle": "Grist & Flour Mill", "nature": "Sanborn Occupancy: Steam Grist, Corn & Flour Mill" }),
  "brl": Object.freeze({ "shortTitle": "Cooperage & Barrel Shop", "nature": "Sanborn Occupancy: Cooperage & Barrel Factory" }),
  "sal": Object.freeze({ "shortTitle": "Saloon", "nature": "Sanborn Occupancy: Saloon & Billiards" }),
  "gro": Object.freeze({ "shortTitle": "Groceries", "nature": "Sanborn Occupancy: Retail & Wholesale Groceries" }),
  "grs": Object.freeze({ "shortTitle": "Groceries & Saloon", "nature": "Sanborn Occupancy: Corner Groceries & Saloon" }),
  "drg": Object.freeze({ "shortTitle": "Drugs & Apothecary", "nature": "Sanborn Occupancy: Drug Store & Pharmacy" }),
  "dry": Object.freeze({ "shortTitle": "Dry Goods", "nature": "Sanborn Occupancy: Dry Goods & Notions" }),
  "clo": Object.freeze({ "shortTitle": "Clothing & Furnishings", "nature": "Sanborn Occupancy: Clothing, Hats & Gents' Furnishings" }),
  "boot": Object.freeze({ "shortTitle": "Boots & Shoes", "nature": "Sanborn Occupancy: Boots, Shoes & Leather" }),
  "mln": Object.freeze({ "shortTitle": "Millinery & Dressmaking", "nature": "Sanborn Occupancy: Millinery & Fancy Goods" }),
  "hdw": Object.freeze({ "shortTitle": "Hardware & Stoves", "nature": "Sanborn Occupancy: Hardware, Stoves & Tinware" }),
  "agr": Object.freeze({ "shortTitle": "Agricultural Implements", "nature": "Sanborn Occupancy: Agricultural Implements & Wagons" }),
  "sad": Object.freeze({ "shortTitle": "Saddlery & Harness", "nature": "Sanborn Occupancy: Saddlery, Harness & Leather" }),
  "frn": Object.freeze({ "shortTitle": "Furniture & Carpets", "nature": "Sanborn Occupancy: Furniture, Mattresses & Carpets" }),
  "bak": Object.freeze({ "shortTitle": "Bakery & Confectionery", "nature": "Sanborn Occupancy: Steam Bakery & Confectionery" }),
  "but": Object.freeze({ "shortTitle": "Meat Market", "nature": "Sanborn Occupancy: Butcher & Meat Market" }),
  "res": Object.freeze({ "shortTitle": "Restaurant & Dining Saloon", "nature": "Sanborn Occupancy: Restaurant & Oyster Saloon" }),
  "bar": Object.freeze({ "shortTitle": "Barber Shop", "nature": "Sanborn Occupancy: Barber Shop & Baths" }),
  "cgr": Object.freeze({ "shortTitle": "Cigars & Tobacco", "nature": "Sanborn Occupancy: Cigars, Tobacco & News" }),
  "jwl": Object.freeze({ "shortTitle": "Jewelry & Watchmaker", "nature": "Sanborn Occupancy: Watchmaker, Jewelry & Silverware" }),
  "bk": Object.freeze({ "shortTitle": "Books, Stationery & Music", "nature": "Sanborn Occupancy: Books, Stationery & Pianos" }),
  "prt": Object.freeze({ "shortTitle": "Printing & Publishing", "nature": "Sanborn Occupancy: Job Printing, Newspaper & Bindery" }),
  "bnk": Object.freeze({ "shortTitle": "Bank & Exchange", "nature": "Sanborn Occupancy: Banking House & Vaults" }),
  "exp": Object.freeze({ "shortTitle": "Express & Telegraph Office", "nature": "Sanborn Occupancy: Express, Telegraph & Ticket Office" }),
  "htl": Object.freeze({ "shortTitle": "Hotel", "nature": "Sanborn Occupancy: Hotel & Sample Rooms" }),
  "bdg": Object.freeze({ "shortTitle": "Boarding & Lodging House", "nature": "Sanborn Occupancy: Boarding & Furnished Rooms" }),
  "lnd": Object.freeze({ "shortTitle": "Laundry", "nature": "Sanborn Occupancy: Steam or Hand Laundry" }),
  "tlr": Object.freeze({ "shortTitle": "Tailor & Dye Works", "nature": "Sanborn Occupancy: Merchant Tailor & Cleaning" }),
  "pht": Object.freeze({ "shortTitle": "Photograph Gallery", "nature": "Sanborn Occupancy: Photographic Studio & Gallery" }),
  "liv": Object.freeze({ "shortTitle": "Livery & Feed Stable", "nature": "Sanborn Occupancy: Livery, Feed & Sale Stable" }),
  "wgn": Object.freeze({ "shortTitle": "Wagon Yard & Corral", "nature": "Sanborn Occupancy: Wagon Yard, Feed & Camp House" }),
  "car": Object.freeze({ "shortTitle": "Carriage & Wagon Shop", "nature": "Sanborn Occupancy: Carriage, Buggy & Wagon Shop" }),
  "crp": Object.freeze({ "shortTitle": "Carpenter & Cabinet Shop", "nature": "Sanborn Occupancy: Carpenter, Joiner & Builder Shop" }),
  "tin": Object.freeze({ "shortTitle": "Tin & Plumbing Shop", "nature": "Sanborn Occupancy: Tin, Sheet-Iron & Plumbing Shop" }),
  "pnt": Object.freeze({ "shortTitle": "Paints, Oils & Wall Paper", "nature": "Sanborn Occupancy: Paints, Oils, Glass & Wall Paper" }),
  "com": Object.freeze({ "shortTitle": "Commission & Produce", "nature": "Sanborn Occupancy: Wholesale Commission, Grain & Produce" }),
  "liq": Object.freeze({ "shortTitle": "Wholesale Liquors & Wines", "nature": "Sanborn Occupancy: Wholesale Wines & Liquors" }),
  "hde": Object.freeze({ "shortTitle": "Hides, Wool & Cotton", "nature": "Sanborn Occupancy: Hides, Wool & Peltries Warehouse" }),
  "mar": Object.freeze({ "shortTitle": "Marble & Stone Yard", "nature": "Sanborn Occupancy: Marble & Granite Monument Works" }),
  "und": Object.freeze({ "shortTitle": "Undertaker", "nature": "Sanborn Occupancy: Undertaker & Coffins" }),
  "the": Object.freeze({ "shortTitle": "Theatre & Opera House", "nature": "Sanborn Occupancy: Theatre, Stage & Auditorium" }),
  "hal": Object.freeze({ "shortTitle": "Public / Fraternal Hall", "nature": "Sanborn Occupancy: Lodge Room & Public Hall" }),
  "sch": Object.freeze({ "shortTitle": "School / Academy", "nature": "Sanborn Occupancy: Public or Parochial School" }),
  "chu": Object.freeze({ "shortTitle": "Church / Chapel", "nature": "Sanborn Occupancy: Church Sanctuary" }),
  "hos": Object.freeze({ "shortTitle": "Hospital / Infirmary", "nature": "Sanborn Occupancy: Hospital & Infirmary" }),
  "fir": Object.freeze({ "shortTitle": "Fire Engine / Hose House", "nature": "Sanborn Occupancy: Fire Station & Hose Co." }),
  "st": Object.freeze({ "shortTitle": "Commercial Storefront", "nature": "Sanborn Occupancy: Commercial Storefront" }),
  "std": Object.freeze({ "shortTitle": "Storefront & Dwelling", "nature": "Sanborn Occupancy: Ground-Floor Store & Upper Dwelling" }),
});

export const ALLOWED_DRAWN_BUILDING_KEYS = Object.freeze(["id", "tier", "px", "rPx", "poly", "blockId", "bordenBlock", "addr", "street", "face", "ward", "title", "nature", "tCode", "oCode", "sNum", "sPt", "sanbornDetails", "wholeBlock", "storiesEst", "status", "lngLat", "spotId", "specialId", "hcad", "lostId", "aliases"]);

export const NULLABLE_BUILDING_PATCH_KEYS = Object.freeze(["blockId", "face", "sPt", "oCode", "sNum", "specialId", "spotId", "hcad", "lostId", "bordenBlock", "poly", "rPx", "sanbornDetails", "wholeBlock"]);

export const HYDRATION_SEED_KEYS = Object.freeze(["ward", "face", "tCode", "oCode", "sNum", "specialId"]);

export const CONFIDENTIAL_OWNER_PATTERN = "\\b(CONFIDENTIAL|CURRENT\\s+OWNER|SEC\\.?\\s*25\\.025|25\\.025|PROTECTED\\s+OWNER|WITHHELD)\\b";

export const DIRECTORY_RESIDENT_KIND = "City Directory Resident";

export const ALLOWED_DIRECTORY_KIND_PATTERN = "^(?:Directory Listing|City Directory Listing|Street Guide Occupant|Commercial Business|Commercial Establishment|Commissioning Owner \\(Contract Record\\)|(?:Church / Religious Congregation|Educational Institution)(?: \\([^)]+\\))?)$";

export const DIRECTORY_OCR_REPLACEMENTS = Object.freeze([Object.freeze(["(?<=[A-Za-z])t\\)(?=uis\\b)", "o"]), Object.freeze(["(?<=[A-Za-z])\\)(?=[a-z])", ""])]);

export const HISTORIC_ADDR_PREFIX_PATTERN = "(?:(?:(?:18|19)\\d{2}\\s+)?Nos?\\.\\s+|(?:Post-1895\\s+)?Approx\\.\\s+)";

export const RESIDENTIAL_DIR_CASE_SENSITIVE_PATTERN = "(?:(?:^|[,;\\s\"])(?:r|h)\\.?$|,\\s*(?:r|h)\\b|(?:^|[;,\\s\"])(?:r|h)\\.?\\s+(?:\\d|(?:[NnSsEeWw]{2}|[Cc]or|[Ss]ame)\\b))";

export const RESIDENTIAL_DIR_OCCUPANT_PATTERN = "(?:(?:^|[,;\\s\"])(?:bds|rms|dom|res)\\.?$|,\\s*(?:bds|rms|dom|res)\\b|(?:^|[;,\\s\"(])(?:bds|rms|res)\\.?\\b|\\(\\s*(?:c|col'?d|wid)\\b|\\b(?:wid|widow|Mrs|Miss)\\b|\\b(?:clk|clerk|lab|laborer|mach|machinist|carp|carpenter|bkpr|bookkeeper|driver|porter|foreman|ironer|washer|cook|waiter|seamstress|teamster|brakeman|switchman|fireman|condr|stenog|salesman|helper|drayman|motorman|carrier|pastor|mngr|mgr|manager|supt|superintendent|engr|engineer|cashr|cashier|btndr|propr|proprietor|molder|tailor|barber|policeman|sec(?:-treas)?|treas|pres|agt|atty|rev|notary|mcht)\\b)";

export const RESIDENTIAL_ROLE_PREFIX_PATTERN = "^[a-z]{1,3}\\s+[A-Z]";

export const COMMERCIAL_DIR_KEYWORD_PATTERN = "\\b(?:co|company|corp|inc|bros|mercantile|bank|hotel|exchange|theatre|theater|opera|church|school|academy|hospital|infirmary|brewery|ice|mill|mills|foundry|iron|works|machine|compress|warehouse|depot|station|livery|stable|bakery|grocer|groceries|saloon|drug|drugs|pharmacy|hardware|dry\\s+goods|furniture|lumber|printing|press|pubs|publishing|laundry|mfg|manufacturing|factory|store|market|mkt|produce|harness|china|supply|realty|pipe|safe|(?:city|town|market|masonic|opera|music|turner'?s?|labor|union|assembly|parish|concert|lecture|exhibition|firemen'?s?|fellows?|knights|saengerfest|sangerfest|billiard|pool|bowling|public)\\s+hall|club|building|bldg|block)\\b";
