-- =============================================================================
-- 6strangers Seed Data
-- =============================================================================

-- Curated country pool (36 countries with crisp visual accent colors for badges)
INSERT OR IGNORE INTO country_pool (code, name, accent_hex, region) VALUES
  ('ar', 'Argentina',   '#5da9e9', 'Americas'),
  ('au', 'Australia',   '#3d6cb9', 'Oceania'),
  ('at', 'Austria',     '#d64545', 'Europe'),
  ('be', 'Belgium',     '#e6b422', 'Europe'),
  ('br', 'Brazil',      '#2e9e5b', 'Americas'),
  ('ca', 'Canada',      '#d94141', 'Americas'),
  ('cl', 'Chile',       '#3568c9', 'Americas'),
  ('co', 'Colombia',    '#f0b429', 'Americas'),
  ('hr', 'Croatia',     '#cf3f3f', 'Europe'),
  ('dk', 'Denmark',     '#c63d3d', 'Europe'),
  ('eg', 'Egypt',       '#c9a227', 'Africa'),
  ('fi', 'Finland',     '#3b6eb5', 'Europe'),
  ('fr', 'France',      '#3a62b0', 'Europe'),
  ('de', 'Germany',     '#4d443d', 'Europe'),
  ('gr', 'Greece',      '#3a7cc4', 'Europe'),
  ('is', 'Iceland',     '#3369b8', 'Europe'),
  ('in', 'India',       '#ea8c2e', 'Asia'),
  ('id', 'Indonesia',   '#d64545', 'Asia'),
  ('ie', 'Ireland',     '#2f9e66', 'Europe'),
  ('it', 'Italy',       '#2d9458', 'Europe'),
  ('jp', 'Japan',       '#d44242', 'Asia'),
  ('ke', 'Kenya',       '#2f7d4d', 'Africa'),
  ('lb', 'Lebanon',     '#d64545', 'Asia'),
  ('mx', 'Mexico',      '#2d8a59', 'Americas'),
  ('ma', 'Morocco',     '#c8463e', 'Africa'),
  ('nl', 'Netherlands', '#e07a32', 'Europe'),
  ('nz', 'New Zealand', '#325a9e', 'Oceania'),
  ('ng', 'Nigeria',     '#2e8f58', 'Africa'),
  ('no', 'Norway',      '#c93f3f', 'Europe'),
  ('ph', 'Philippines', '#3c6fc2', 'Asia'),
  ('pl', 'Poland',      '#d64b4b', 'Europe'),
  ('pt', 'Portugal',    '#2e8f57', 'Europe'),
  ('sn', 'Senegal',     '#2f9458', 'Africa'),
  ('kr', 'South Korea', '#3d6cb9', 'Asia'),
  ('es', 'Spain',       '#d95d39', 'Europe'),
  ('se', 'Sweden',      '#3c7ec4', 'Europe');

-- Typing Race prompts (cursed, witty, fast-to-read sentences)
INSERT OR IGNORE INTO prompt_bank (game_type, category, text, difficulty) VALUES
  ('race', 'chaotic',  'Six strangers enter a room and immediately argue about cereal soup.', 'normal'),
  ('race', 'chaotic',  'My Wi-Fi drops only during the most important five seconds of my life.', 'normal'),
  ('race', 'late-night', 'Nothing builds friendship faster than surviving a 3am snack crisis.', 'normal'),
  ('race', 'relatable', 'I opened the fridge three times hoping the snacks had leveled up.', 'easy'),
  ('race', 'relatable', 'Sending one risky emoji instead of writing a whole honest paragraph.', 'normal'),
  ('race', 'chaotic',  'The pigeon outside my window has been silently judging my deadlines.', 'normal'),
  ('race', 'absurd',   'Never trust a toaster that stares back at you with quiet ambition.', 'easy'),
  ('race', 'absurd',   'Seven raccoons wearing trench coats just approved my pull request.', 'normal'),
  ('race', 'late-night', 'Typing really fast does not make me smarter, it just makes typos dramatic.', 'hard'),
  ('race', 'relatable', 'My sleep schedule is basically a randomized playlist on endless shuffle.', 'normal'),
  ('race', 'chaotic',  'Someone put pineapple on waffles and now the timeline is completely broken.', 'normal'),
  ('race', 'absurd',   'A tiny duck with sunglasses stole my bus seat and paid exact change.', 'easy'),
  ('race', 'relatable', 'I rehearsed ordering coffee twelve times and still said you too.', 'easy'),
  ('race', 'chaotic',  'Quick, pretend we are solving a mystery instead of procrastinating.', 'normal'),
  ('race', 'absurd',   'The potato rolled off the counter like it had an urgent dentist visit.', 'hard'),
  ('race', 'late-night', 'Every group chat has one lurker who only speaks once every leap year.', 'normal');

-- Emoji Charades prompts (word + category + emoji_hint used by demo bot drawer)
INSERT OR IGNORE INTO prompt_bank (game_type, category, text, difficulty, emoji_hint) VALUES
  ('charades', 'food',     'pizza',      'easy',   '🍕🧀🔥🇮🇹'),
  ('charades', 'food',     'sushi',      'easy',   '🍣🍚🥢🐟'),
  ('charades', 'food',     'pancake',    'normal', '🥞🧈🍯🍳'),
  ('charades', 'food',     'popcorn',    'easy',   '🌽💥🍿🎬'),
  ('charades', 'food',     'taco',       'easy',   '🌮🌶️🥑🍋'),
  ('charades', 'animal',   'penguin',    'easy',   '🐧🧊❄️🐟'),
  ('charades', 'animal',   'octopus',    'normal', '🐙🌊8️⃣🦑'),
  ('charades', 'animal',   'giraffe',    'easy',   '🦒🌳☀️🍃'),
  ('charades', 'animal',   'raccoon',    'normal', '🦝🗑️🌙🎭'),
  ('charades', 'animal',   'hedgehog',   'hard',   '🦔🍂💨🔵'),
  ('charades', 'object',   'umbrella',   'easy',   '☔🌧️☁️🛡️'),
  ('charades', 'object',   'compass',    'normal', '🧭🗺️⬆️🌲'),
  ('charades', 'object',   'telescope',  'normal', '🔭🌌🌙⭐'),
  ('charades', 'object',   'backpack',   'easy',   '🎒📚✏️🚌'),
  ('charades', 'activity', 'camping',    'easy',   '⛺🔥🌲🌙'),
  ('charades', 'activity', 'surfing',    'easy',   '🏄🌊☀️🏖️'),
  ('charades', 'activity', 'karaoke',    'normal', '🎤🎶✨😳'),
  ('charades', 'activity', 'cooking',    'easy',   '👨‍🍳🍳🔥🧂'),
  ('charades', 'place',    'volcano',    'easy',   '🌋🔥💨⛰️'),
  ('charades', 'place',    'airport',    'normal', '✈️🧳🛂⏰'),
  ('charades', 'place',    'library',    'normal', '📚🤫🪑💡'),
  ('charades', 'place',    'museum',     'normal', '🏛️🖼️🗿👀'),
  ('charades', 'movie',    'inception',  'hard',   '😴💤🌀🏙️'),
  ('charades', 'movie',    'titanic',    'normal', '🚢🧊🌊💔');

-- Direct sponsor slots (clean, original 6strangers defaults — customize in DB or public/ads.json)
INSERT OR IGNORE INTO sponsor_slots
  (slot_key, tier_name, size_class, price_usd_week, is_booked, brand_name, headline, description, cta_label, cta_url, social_label, social_url, icon_label, active)
VALUES
  ('featured', 'Featured', 'featured', 250, 1,
   '6strangers Spotlight',
   'Put your brand in front of live 6-person rooms.',
   'Direct weekly placement with zero ad networks and zero trackers. Reach groups hanging out, chatting, and playing mini-games in real time.',
   'Book this slot →',
   '#sponsor',
   'See pricing',
   '#sponsors',
   '6S',
   1),
  ('middle', 'Saturn', 'full', 150, 0, NULL, 'Your ad here', 'Saturn · $150 / week', NULL, NULL, NULL, NULL, NULL, 1),
  ('small1', 'Mars',   'half', 100, 0, NULL, 'Your ad here', 'Mars · $100 / week',   NULL, NULL, NULL, NULL, NULL, 1),
  ('small2', 'Venus',  'half', 100, 0, NULL, 'Your ad here', 'Venus · $100 / week',  NULL, NULL, NULL, NULL, NULL, 1);

-- Initial daily metrics row
INSERT OR IGNORE INTO app_metrics_daily (day, rooms_matched, messages_sent, games_played, reports_received)
VALUES (date('now'), 0, 0, 0, 0);
