import type { Locale } from '@/lib/i18n';

export type GuideCategoryId =
  | 'discover'
  | 'player'
  | 'audio'
  | 'library'
  | 'social'
  | 'settings';

export type GuideFilterId = 'all' | GuideCategoryId;

export type MonolitikMood =
  | 'wave'
  | 'search'
  | 'vibe'
  | 'studio'
  | 'vault'
  | 'party'
  | 'settings'
  | 'curious';

export type GuideIconId =
  | 'compass'
  | 'command'
  | 'sparkles'
  | 'activity'
  | 'heart'
  | 'disc'
  | 'play'
  | 'maximize'
  | 'waves'
  | 'video'
  | 'car'
  | 'monitor'
  | 'sliders'
  | 'cloud-rain'
  | 'lyrics'
  | 'queue'
  | 'library'
  | 'playlists'
  | 'download'
  | 'wifi-off'
  | 'upload'
  | 'radio'
  | 'users'
  | 'pulse'
  | 'share'
  | 'cloud'
  | 'laptop'
  | 'palette'
  | 'scrobble'
  | 'server'
  | 'keyboard'
  | 'globe'
  | 'smartphone'
  | 'message';

export type GuideActionId =
  | 'page:discover'
  | 'page:sonic-radar'
  | 'page:library'
  | 'page:library-offline'
  | 'page:playlists'
  | 'page:local-drop'
  | 'panel:dsp'
  | 'panel:lyrics'
  | 'panel:queue'
  | 'modal:command-palette'
  | 'modal:theater'
  | 'modal:car-mode'
  | 'modal:jam'
  | 'modal:friends'
  | 'modal:pulse'
  | 'modal:share-card'
  | 'modal:theme-studio'
  | 'modal:scrobble'
  | 'modal:stream-node'
  | 'modal:shortcuts'
  | 'modal:auth'
  | 'modal:feedback'
  | 'modal:support'
  | 'action:install-app'
  | 'action:taste-onboarding'
  | 'action:connect';

export interface LocalizedText {
  en: string;
  ru: string;
  uk: string;
}

export interface GuideActionSpec {
  id: GuideActionId;
  label: LocalizedText;
  requiresTrack?: boolean;
  requiresAuth?: boolean;
}

export interface MonolitikArticle {
  id: string;
  category: GuideCategoryId;
  mood: MonolitikMood;
  icon: GuideIconId;
  shortcut?: string;
  title: LocalizedText;
  summary: LocalizedText;
  description: LocalizedText;
  whereDesktop: LocalizedText;
  whereMobile?: LocalizedText;
  tip: LocalizedText;
  keywords: string[];
  action?: GuideActionSpec;
  secondaryAction?: GuideActionSpec;
  showVisualizerDemo?: boolean;
  showLanguageSwitcher?: boolean;
}

export const GUIDE_CATEGORY_ORDER: GuideFilterId[] = [
  'all',
  'discover',
  'player',
  'audio',
  'library',
  'social',
  'settings',
];

/**
 * Full lazy-loaded directory of every user-facing feature in MONOLITH.
 * Deliberately excludes internal admin tools (NodeAdminModal / /api/admin/*).
 */
export const MONOLITIK_CATALOG: MonolitikArticle[] = [
  /* ======================= 1. SEARCH & DISCOVERY ======================= */
  {
    id: 'discover',
    category: 'discover',
    mood: 'search',
    icon: 'compass',
    title: {
      en: 'Discover & Lyric Search',
      ru: 'Обзор, поиск и поиск по тексту',
      uk: 'Огляд, пошук і пошук за текстом',
    },
    summary: {
      en: 'Global track, artist & album search across YouTube and Audius, plus lyric-phrase matching.',
      ru: 'Поиск треков, артистов и альбомов в YouTube и Audius, а также поиск песни по строчке.',
      uk: 'Пошук треків, артистів та альбомів у YouTube й Audius, а також пошук пісні за рядком.',
    },
    description: {
      en: 'Your home feed for finding anything fast. Switch between YouTube and Audius tabs, filter results by tracks, artists or playlists, and toggle Lyric Phrase Search when you only remember a line from the chorus — MONOLITH matches it via LRCLIB and finds the audio.',
      ru: 'Главная точка входа для поиска музыки. Переключайся между YouTube и Audius, фильтруй выдачу по трекам, артистам и плейлистам, а если помнишь только пару слов из припева — включи режим поиска по фразе из текста через LRCLIB.',
      uk: 'Головна сторінка для швидкого пошуку музики. Перемикайся між YouTube та Audius, фільтруй результати за треками, артистами й плейлистами, а якщо пам’ятаєш лише рядок із приспіву — увімкни пошук за фразою через LRCLIB.',
    },
    whereDesktop: {
      en: 'Left Sidebar → Discover (first tab), then the main search bar.',
      ru: 'Левая панель → «Обзор» (первый пункт), далее строка поиска.',
      uk: 'Ліва панель → «Огляд» (перший пункт), далі рядок пошуку.',
    },
    whereMobile: {
      en: 'Bottom navigation bar → Discover tab.',
      ru: 'Нижняя панель → вкладка «Обзор».',
      uk: 'Нижня панель → вкладка «Огляд».',
    },
    tip: {
      en: 'Your recent searches stay right under the input field, and Audius continues working 24/7 even when your Stream Node is offline.',
      ru: 'Последние запросы сохраняются прямо под строкой поиска, а Audius работает напрямую 24/7, даже если Stream Node временно офлайн.',
      uk: 'Останні запити зберігаються під рядком пошуку, а Audius працює напряму 24/7, навіть якщо Stream Node офлайн.',
    },
    keywords: [
      'search', 'discover', 'youtube', 'audius', 'lyrics search', 'lrclib', 'find song', 'filter',
      'поиск', 'обзор', 'найти песню', 'по тексту', 'по строчке', 'фраза', 'ютуб',
      'пошук', 'огляд', 'знайти пісню', 'за текстом', 'за рядком',
    ],
    action: {
      id: 'page:discover',
      label: { en: 'Open Discover', ru: 'Открыть Обзор', uk: 'Відкрити Огляд' },
    },
  },
  {
    id: 'command-palette',
    category: 'discover',
    mood: 'search',
    icon: 'command',
    shortcut: 'Ctrl+K / ⌘K',
    title: {
      en: 'Quick Command Palette',
      ru: 'Быстрая палитра команд',
      uk: 'Швидка палітра команд',
    },
    summary: {
      en: 'Raycast-style launcher for instant search, playback actions, DSP presets and themes.',
      ru: 'Моментальный поиск треков, переключение экранов, пресетов DSP и тем с клавиатуры.',
      uk: 'Миттєвий пошук треків, запуск дій, пресетів DSP та тем з клавіатури.',
    },
    description: {
      en: 'One shortcut controls almost everything in MONOLITH without leaving your current view: jump to any section, search your library or online tracks, switch themes, toggle 8D/DSP presets, open Jam, Pulse, or control playback.',
      ru: 'Единое окно, из которого можно управлять почти всем MONOLITH, не покидая текущий экран: искать треки в библиотеке и онлайн, открывать любые разделы, переключать темы, DSP-пресеты, Jam и плеер.',
      uk: 'Одне вікно для керування майже всім MONOLITH без переходу зі сторінки: пошук треків у медіатеці й онлайн, швидкий перехід у розділи, зміна тем, DSP-пресетів, Jam та плеєра.',
    },
    whereDesktop: {
      en: 'Press Ctrl+K (⌘K on Mac) or click the Search button in the top header.',
      ru: 'Нажми Ctrl+K (⌘K на Mac) или кнопку поиска в верхней шапке.',
      uk: 'Натисни Ctrl+K (⌘K на Mac) або кнопку пошуку у верхній шапці.',
    },
    whereMobile: {
      en: 'Tap the magnifying glass icon in the top-right header.',
      ru: 'Нажми иконку лупы в правом верхнем углу шапки.',
      uk: 'Натисни іконку лупи у правому верхньому куті шапки.',
    },
    tip: {
      en: 'Use ArrowUp / ArrowDown + Enter to run commands hands-free, and press Esc to dismiss immediately.',
      ru: 'Листай пункты стрелками ↑/↓, запускай по Enter и закрывай через Esc — мышь вообще не нужна.',
      uk: 'Гортай пункти стрілками ↑/↓, запускай через Enter і закривай Esc — миша навіть не потрібна.',
    },
    keywords: [
      'command', 'palette', 'ctrl+k', 'cmd+k', 'raycast', 'quick search', 'launcher', 'jump',
      'палитра', 'быстрая команда', 'быстрый поиск', 'команды', 'хоткей',
      'палітра', 'швидка команда', 'швидкий пошук',
    ],
    action: {
      id: 'modal:command-palette',
      label: { en: 'Open Palette', ru: 'Открыть палитру', uk: 'Відкрити палітру' },
    },
  },
  {
    id: 'my-wave',
    category: 'discover',
    mood: 'vibe',
    icon: 'sparkles',
    title: {
      en: 'My Wave & For You Mixes',
      ru: 'Моя волна и персональные миксы',
      uk: 'Моя хвиля та персональні мікси',
    },
    summary: {
      en: 'Personal feed built from your likes, listens & followed artists with 5 vibe modes.',
      ru: 'Бесконечная лента по твоим лайкам, прослушиваниям и подпискам с 5 режимами настроения.',
      uk: 'Персональна стрічка на основі лайків, прослуховувань і підписок із 5 режимами настрою.',
    },
    description: {
      en: 'Your smart personal radio inside Discover. It caches locally for instant 0 ms display, adapts as you like, skip or dislike tracks, and lets you tune the mix between 5 modes: Wave, Discover (fresh finds), Repeat (favorites), Night (chill), and Energy (high tempo).',
      ru: 'Умная персональная волна внутри «Обзора». Кэшируется локально для мгновенного открытия, подстраивается под твои лайки, скипы и дизлайки и умеет переключаться между 5 режимами: Wave, Discover (новинки), Repeat (любимое), Night (спокойное) и Energy (драйв).',
      uk: 'Розумна персональна хвиля всередині «Огляду». Кешується локально для миттєвого запуску, підлаштовується під лайки, пропуски й дизлайки та має 5 режимів: Wave, Discover (нове), Repeat (улюблене), Night (нічний чіл) і Energy (драйв).',
    },
    whereDesktop: {
      en: 'Discover page → Hero launch button or the For You / My Wave section below search.',
      ru: 'Раздел «Обзор» → кнопка запуска в баннере или блок «Для тебя / Моя волна» под поиском.',
      uk: 'Розділ «Огляд» → кнопка запуску в банері або блок «Для тебе / Моя хвиля» під пошуком.',
    },
    tip: {
      en: 'Use the dislike button in the player or track menu when a song misses your vibe — My Wave immediately lowers similar picks.',
      ru: 'Если трек не зашёл — жми дизлайк в плеере или меню трека: Моя волна быстро уберёт похожее из рекомендаций.',
      uk: 'Якщо трек не підійшов — тисни дизлайк у плеєрі чи меню треку: Моя хвиля одразу зменшить схожі рекомендації.',
    },
    keywords: [
      'my wave', 'for you', 'recommendations', 'radio', 'mix', 'night', 'energy', 'repeat', 'feed', 'taste',
      'моя волна', 'для тебя', 'рекомендации', 'микс', 'ночь', 'энергия', 'лента', 'поток',
      'моя хвиля', 'для тебе', 'рекомендації', 'мікс', 'стрічка',
    ],
    action: {
      id: 'page:discover',
      label: { en: 'Go to My Wave', ru: 'Открыть Мою волну', uk: 'Відкрити Мою хвилю' },
    },
  },
  {
    id: 'sonic-radar',
    category: 'discover',
    mood: 'vibe',
    icon: 'activity',
    title: {
      en: 'Sonic Radar (Mood Matrix)',
      ru: 'Sonic Radar (матрица настроений)',
      uk: 'Sonic Radar (матриця настроїв)',
    },
    summary: {
      en: 'Interactive 2D mood map that discovers tracks by energy and emotional tone.',
      ru: 'Интерактивная 2D-карта настроений для подбора треков по энергии и атмосфере.',
      uk: 'Інтерактивна 2D-мапа настроїв для підбору треків за енергією та атмосферою.',
    },
    description: {
      en: 'Instead of typing a genre, drag the white seeker dot across the 2D plane: horizontal axis shifts energy, vertical shifts dark vs. bright atmosphere. Switch between Online Radar (live tracks from YouTube / Audius) and Local Vault (maps your own saved library).',
      ru: 'Вместо поиска по жанрам просто перетащи белую точку по 2D-сетке: оси меняют энергию и настроение от тёмного нуара до яркого драйва. Есть два режима: Online Radar (живой подбор из сети) и Local Vault (сортировка твоей собственной библиотеки).',
      uk: 'Замість пошуку за жанром просто перетягни білу точку на 2D-площині: осі керують енергією та настроєм від темного нуару до яскравого драйву. Є два режими: Online Radar (онлайн-підбір) та Local Vault (твоя власна медіатека).',
    },
    whereDesktop: {
      en: 'Left Sidebar → Sonic Radar.',
      ru: 'Левая панель → «Звуковой радар» (Sonic Radar).',
      uk: 'Ліва панель → «Звуковий радар» (Sonic Radar).',
    },
    whereMobile: {
      en: 'Bottom navigation bar → Radar tab.',
      ru: 'Нижняя панель → вкладка «Радар».',
      uk: 'Нижня панель → вкладка «Радар».',
    },
    tip: {
      en: 'Release the dot and wait half a second — MONOLITH debounces requests smoothly so you can explore corners without lag, then hit Play Mix to queue the whole zone.',
      ru: 'Отпусти точку и подожди полсекунды — радар сам обновит список без лишних запросов, а кнопкой запуска можно сразу поставить в очередь всю зону.',
      uk: 'Відпусти точку й зачекай пів секунди — радар автоматично підвантажить треки зони, і ти зможеш запустити весь мікс одним кліком.',
    },
    keywords: [
      'sonic radar', 'mood', 'matrix', '2d', 'vibe', 'energy', 'darkwave', 'ambient', 'vault',
      'радар', 'звуковой радар', 'матрица', 'настроение', 'атмосфера', 'вайб',
      'звуковий радар', 'матриця', 'настрій',
    ],
    action: {
      id: 'page:sonic-radar',
      label: { en: 'Open Sonic Radar', ru: 'Открыть Sonic Radar', uk: 'Відкрити Sonic Radar' },
    },
  },
  {
    id: 'taste-onboarding',
    category: 'discover',
    mood: 'wave',
    icon: 'heart',
    title: {
      en: 'Taste Onboarding',
      ru: 'Настройка музыкальных вкусов',
      uk: 'Налаштування музичних смаків',
    },
    summary: {
      en: 'Pick favorite artists to seed My Wave and recommendations right from day one.',
      ru: 'Выбор любимых артистов, чтобы Моя волна попадала в цель с первой минуты.',
      uk: 'Вибір улюблених артистів, щоб Моя хвиля влучала в смак із першої хвилини.',
    },
    description: {
      en: 'Available for signed-in accounts. Choose artists from the curated grid or search any artist by name. MONOLITH follows them, records positive taste signals, rebuilds your For You feed and syncs your profile to the cloud.',
      ru: 'Доступна после входа в аккаунт. Отметь любимых исполнителей из подборки или найди любых через поиск — MONOLITH подпишется на них, сразу соберёт персональную ленту «Для тебя» и сохранит профиль вкусов в облаке.',
      uk: 'Доступна після входу в акаунт. Обери улюблених виконавців із добірки або знайди будь-кого через пошук — MONOLITH підпишеться на них, оновить стрічку «Для тебе» й синхронізує смаки в хмарі.',
    },
    whereDesktop: {
      en: 'Appears automatically after first sign-in — or reopen it right here anytime.',
      ru: 'Открывается автоматически после первого входа — либо запусти заново кнопкой ниже.',
      uk: 'З’являється автоматично після першого входу — або відкрий знову кнопкою нижче.',
    },
    tip: {
      en: 'Pick 3 to 6 distinct artists across your favorite moods for the most balanced My Wave mix.',
      ru: 'Выбери 3–6 разных артистов под свои любимые настроения — так Моя волна получится самой разнообразной.',
      uk: 'Обери 3–6 різних артистів під різні настрої — так Моя хвиля буде найцікавішою.',
    },
    keywords: [
      'taste', 'onboarding', 'artists', 'preferences', 'personalize', 'cold start', 'seed',
      'вкусы', 'настройка вкусов', 'онбординг', 'персонализация', 'любимые артисты',
      'смаки', 'налаштування смаків', 'онбординг', 'персоналізація',
    ],
    action: {
      id: 'action:taste-onboarding',
      requiresAuth: true,
      label: { en: 'Tune My Tastes', ru: 'Настроить вкусы', uk: 'Налаштувати смаки' },
    },
  },
  {
    id: 'artist-album-actions',
    category: 'discover',
    mood: 'search',
    icon: 'disc',
    title: {
      en: 'Artist/Album Pages, Track Menu & Swipes',
      ru: 'Карточки артистов/альбомов, меню трека и свайпы',
      uk: 'Картки артистів/альбомів, меню треку та свайпи',
    },
    summary: {
      en: 'Dedicated artist & album views, follow artists, track context menu and mobile swipe gestures.',
      ru: 'Отдельные страницы артистов и альбомов, подписки, меню действий трека и свайпы на телефоне.',
      uk: 'Окремі сторінки артистів і альбомів, підписки, меню дій треку та свайпи на телефоні.',
    },
    description: {
      en: 'Click any artist name or album card to open a full discography view with follow toggle, top tracks and back-history navigation. Every track row has a menu to play next, add to queue, save to a playlist, start track radio, download offline, share or open Share Card.',
      ru: 'Нажми на имя артиста или обложку альбома, чтобы открыть полную страницу с топ-треками, альбомами и кнопкой подписки. У каждого трека есть меню: включить следующим, добавить в очередь или плейлист, запустить радио по треку, сохранить офлайн, поделиться или сделать Share Card.',
      uk: 'Натисни на ім’я артиста чи альбом, щоб відкрити повну сторінку з топ-треками, релізами та підпискою. У кожного треку є меню: відтворити наступним, додати в чергу чи плейлист, запустити радіо, зберегти офлайн, поділитися або створити Share Card.',
    },
    whereDesktop: {
      en: 'Click any artist/album title, or click the "⋯" action button on the right of any track row.',
      ru: 'Клик по имени артиста/альбома или по кнопке «⋯» справа в строке трека.',
      uk: 'Клік по імені артиста/альбома або по кнопці «⋯» праворуч у рядку треку.',
    },
    whereMobile: {
      en: 'Swipe track rows left/right for quick queue/like, or tap "⋯" to open the bottom Action Sheet.',
      ru: 'Свайпай строку трека влево/вправо для быстрых действий или нажми «⋯» для нижней шторки.',
      uk: 'Свайпай рядок треку вліво/вправо для швидких дій або тисни «⋯» для нижньої шторки.',
    },
    tip: {
      en: 'Followed artists automatically show up in Library → Artists and boost their tracks inside My Wave.',
      ru: 'Артисты, на которых ты подписался, хранятся в «Медиатеке» и чаще появляются в Моей волне.',
      uk: 'Артисти, на яких ти підписався, відображаються в «Медіатеці» й підсилюють твою Мою хвилю.',
    },
    keywords: [
      'artist', 'album', 'follow', 'track menu', 'swipe', 'action sheet', 'play next', 'radio', 'discography',
      'артист', 'альбом', 'подписка', 'меню трека', 'свайп', 'свайпы', 'шторка', 'следующим', 'радио',
      'артист', 'альбом', 'підписка', 'меню треку', 'свайпи', 'дискографія',
    ],
    action: {
      id: 'page:discover',
      label: { en: 'Explore Tracks', ru: 'К трекам в Обзор', uk: 'До треків в Огляд' },
    },
  },

  /* ======================== 2. PLAYER & VISUALS ======================== */
  {
    id: 'dock-player',
    category: 'player',
    mood: 'vibe',
    icon: 'play',
    shortcut: 'Space',
    title: {
      en: 'Dock Player & Waveform Scrubber',
      ru: 'Док-плеер и Waveform-перемотка',
      uk: 'Док-плеєр і Waveform-перемотування',
    },
    summary: {
      en: 'Floating transport bar with live waveform seeking, like, offline save, radio, shuffle & repeat.',
      ru: 'Плавающая панель управления с волной перемотки, лайком, офлайн-сохранением, радио и повтором.',
      uk: 'Плаваюча панель керування з хвилею перемотування, лайком, офлайн-збереженням, радіо й повтором.',
    },
    description: {
      en: 'Appears at the bottom as soon as you start playing a track. Click or drag anywhere along the visual waveform to scrub accurately, like/dislike the song, trigger track radio, cache offline, share a deep link, adjust volume or open Queue / Lyrics / DSP / Theater.',
      ru: 'Появляется внизу экрана, как только играет трек. Кликни или потяни по визуальной волне (Waveform) для точной перемотки, ставь лайк/дизлайк, запускай радио по треку, сохраняй в офлайн, делись ссылкой, крути громкость или открывай Очередь, Текст, DSP и Theater.',
      uk: 'З’являється внизу екрана під час відтворення. Клікай або тягни по візуальній хвилі (Waveform) для точного перемотування, став лайк/дизлайк, запускай радіо, кешуй офлайн, регулюй гучність або відкривай Чергу, Лірику, DSP чи Theater.',
    },
    whereDesktop: {
      en: 'Bottom floating dock across all pages.',
      ru: 'Плавающая нижняя панель на любом экране.',
      uk: 'Плаваюча нижня панель на будь-якому екрані.',
    },
    whereMobile: {
      en: 'Compact mini-player right above the bottom tab bar — tap it to enter Zen Theater.',
      ru: 'Компактный мини-плеер над нижней навигацией — нажми на него, чтобы открыть Zen Theater.',
      uk: 'Компактний міні-плеєр над нижньою навігацією — торкнися, щоб відкрити Zen Theater.',
    },
    tip: {
      en: 'On mobile, swipe the mini-player horizontally to switch to the next or previous track. On desktop, use ←/→ for ±5s and Shift+←/→ to skip.',
      ru: 'На телефоне свайпай мини-плеер влево/вправо для переключения трека. На ПК: ←/→ мотают на ±5 с, а Shift+←/→ переключают трек.',
      uk: 'На телефоні свайпай міні-плеєр вліво/вправо для зміни треку. На ПК: ←/→ мотають на ±5 с, а Shift+←/→ перемикають трек.',
    },
    keywords: [
      'player', 'dock', 'waveform', 'scrubber', 'seek', 'volume', 'shuffle', 'repeat', 'play', 'pause', 'space',
      'плеер', 'док', 'волна', 'перемотка', 'громкость', 'повтор', 'пауза', 'мини-плеер',
      'плеєр', 'хвиля', 'перемотування', 'гучність',
    ],
    action: {
      id: 'page:discover',
      label: { en: 'Pick a Track', ru: 'Выбрать трек', uk: 'Обрати трек' },
    },
  },
  {
    id: 'zen-theater',
    category: 'player',
    mood: 'vibe',
    icon: 'maximize',
    shortcut: 'T',
    title: {
      en: 'Zen Theater (Fullscreen Player)',
      ru: 'Zen Theater (полноэкранный плеер)',
      uk: 'Zen Theater (повноекранний плеєр)',
    },
    summary: {
      en: 'Distraction-free fullscreen stage with large cover art, live visualizers, lyrics & clips.',
      ru: 'Полноэкранная сцена без лишнего шума: крупная обложка, визуализаторы, лирика и клипы.',
      uk: 'Повноекранна сцена без зайвого шуму: велика обкладинка, візуалізатори, лірика та кліпи.',
    },
    description: {
      en: 'Immersive fullscreen mode combining reactive background visuals, high-res artwork (toggle monochrome or color), synced lyrics panel, YouTube video switcher, Car Mode launch and full transport controls.',
      ru: 'Иммерсивный полноэкранный режим: живые фоновые визуализаторы, крупная обложка (можно переключать Ч/Б и цвет), синхронная лирика, переключение на YouTube-клип, запуск Режима Авто и полное управление воспроизведением.',
      uk: 'Імерсивний повноекранний режим: живі фонові візуалізатори, велика обкладинка (Ч/Б або колір), синхронна лірика, перемикання на YouTube-кліп, запуск Режиму Авто та повне керування треком.',
    },
    whereDesktop: {
      en: 'Press T or click the expand icon / cover art inside the bottom Dock Player.',
      ru: 'Нажми клавишу T или кликни по обложке / иконке разворачивания в Док-плеере.',
      uk: 'Натисни клавішу T або клікни по обкладинці / іконці розгортання в Док-плеєрі.',
    },
    whereMobile: {
      en: 'Tap anywhere on the bottom mini-player bar.',
      ru: 'Нажми в любом месте на нижний мини-плеер.',
      uk: 'Торкнися нижнього міні-плеєра.',
    },
    tip: {
      en: 'Click the cover art in Zen Theater or toggle Monochrome mode if you prefer strict Neo-Noir contrast over vivid colors.',
      ru: 'Закрыть Zen Theater можно по Esc или свайпом вниз на телефоне. А в Студии тем можно включить Adaptive Cover Sync под цвет обложки!',
      uk: 'Закрити Zen Theater можна клавішею Esc. А в Студії тем увімкни Adaptive Cover Sync, щоб інтерфейс підлаштовувався під колір обкладинки!',
    },
    keywords: [
      'theater', 'zen', 'fullscreen', 'stage', 'cover', 'monochrome', 'immersive',
      'театр', 'полноэкранный', 'сцена', 'обложка', 'дзен',
      'повноекранний', 'обкладинка',
    ],
    action: {
      id: 'modal:theater',
      requiresTrack: true,
      label: { en: 'Open Zen Theater', ru: 'Открыть Zen Theater', uk: 'Відкрити Zen Theater' },
    },
  },
  {
    id: 'visualizers',
    category: 'player',
    mood: 'vibe',
    icon: 'waves',
    showVisualizerDemo: true,
    title: {
      en: '4 Audio-Reactive Visualizers',
      ru: '4 живых аудио-визуализатора',
      uk: '4 живі аудіо-візуалізатори',
    },
    summary: {
      en: 'Real-time Wave, Bars, Orbit/Mesh and 3D WebGL Monolith cube reacting to bass, mids & highs.',
      ru: 'Режимы Wave, Bars, Orbit (Сетка) и 3D-куб на WebGL — реагируют на бас, середину и высокие.',
      uk: 'Режими Wave, Bars, Orbit (Сітка) та 3D-куб на WebGL — реагують на бас, середину й високі.',
    },
    description: {
      en: 'Powered by Web Audio FFT analysis and tuned to follow your active Theme Studio accent colors automatically. Switch between smooth analog Wave, classic spectrum Bars, glowing particle Orbit/Mesh, and the rotating 3D WebGL Monolith.',
      ru: 'Работают от реального FFT-анализа Web Audio и автоматически красятся в акцентные цвета твоей текущей темы. Доступны 4 стиля: плавная «Волна» (Wave), спектр «Полосы» (Bars), частицы «Орбита/Сетка» (Orbit) и вращающийся 3D-куб WebGL.',
      uk: 'Працюють від реального FFT-аналізу Web Audio й автоматично підхоплюють акцентні кольори твоєї теми. Доступні 4 стилі: плавна «Хвиля» (Wave), спектр «Смуги» (Bars), частинки «Орбіта/Сітка» (Orbit) і 3D-куб WebGL.',
    },
    whereDesktop: {
      en: 'Top header 4-icon pill (on lg+ screens) and inside the top bar of Zen Theater.',
      ru: 'Переключатель из 4 иконок в верхней шапке (на широких экранах) и вверху Zen Theater.',
      uk: 'Перемикач із 4 іконок у верхній шапці (на широких екранах) та зверху Zen Theater.',
    },
    whereMobile: {
      en: 'Top-right Menu popover → Visualizer pill, and directly in the top bar of Zen Theater.',
      ru: 'Меню в правом верхнем углу → полоска «Визуализатор», а также прямо вверху Zen Theater.',
      uk: 'Меню у правому верхньому куті → рядок «Візуалізатор», а також прямо зверху Zen Theater.',
    },
    tip: {
      en: 'Try switching modes right below — both the Hero backdrop and Zen Theater update live!',
      ru: 'Переключи режим прямо ниже — фон в «Обзоре» и Zen Theater обновятся мгновенно!',
      uk: 'Перемкни режим просто нижче — фон в «Огляді» та Zen Theater оновляться миттєво!',
    },
    keywords: [
      'visualizer', 'wave', 'bars', 'orbit', 'mesh', 'particles', '3d', 'webgl', 'cube', 'fft', 'spectrum',
      'визуализатор', 'волна', 'полосы', 'спектр', 'орбита', 'сетка', '3д', 'куб',
      'візуалізатор', 'хвиля', 'смуги', 'сітка', 'орбіта',
    ],
  },
  {
    id: 'video-cinema',
    category: 'player',
    mood: 'vibe',
    icon: 'video',
    title: {
      en: 'Synced YouTube Clips & Cinema BG',
      ru: 'Синхронные YouTube-клипы и Cinema-фон',
      uk: 'Синхронні YouTube-кліпи та Cinema-фон',
    },
    summary: {
      en: 'Watch official music videos synced tightly to MONOLITH audio + DSP, or stretch as Cinema backdrop.',
      ru: 'Смотри клип синхронно с аудио и DSP-эффектами MONOLITH или включай его фоном Cinema.',
      uk: 'Дивися кліп синхронно з аудіо та DSP-ефектами MONOLITH або розтягуй його як Cinema-фон.',
    },
    description: {
      en: 'For any YouTube track, flip the Cover / Video toggle inside Zen Theater. The video stays muted and auto-synced to the exact playback clock & speed of the audio engine — meaning your EQ, reverb and 8D effects stay active while watching. Cinema mode fills the whole background.',
      ru: 'Для любого YouTube-трека в Zen Theater доступен переключатель «Обложка / Видео». Видео идёт без собственного звука и жёстко синхронизируется с часами и скоростью аудиодвижка — все твои эффекты EQ, 8D и реверб продолжают работать. Режим Cinema разворачивает клип на весь фон.',
      uk: 'Для будь-якого YouTube-треку в Zen Theater є перемикач «Обкладинка / Відео». Відео вимкнене за звуком і синхронізується з таймером і швидкістю аудіодвижка — твій EQ, 8D та реверб продовжують працювати. Режим Cinema заповнює кліпом увесь фон.',
    },
    whereDesktop: {
      en: 'Inside Zen Theater → top bar Cover | Video toggle and Cinema button (YouTube tracks only).',
      ru: 'Внутри Zen Theater → переключатель Обложка | Видео и кнопка Cinema (для YouTube-треков).',
      uk: 'Усередині Zen Theater → перемикач Обкладинка | Відео та кнопка Cinema (для YouTube-треків).',
    },
    tip: {
      en: 'Seeking on the waveform or changing playback speed in DSP automatically re-syncs the video frame.',
      ru: 'Перемотка по волне и смена скорости в DSP автоматически подтягивают видео к нужной секунде.',
      uk: 'Перемотування по хвилі та зміна швидкості в DSP автоматично підтягують відео до потрібної секунди.',
    },
    keywords: [
      'video', 'clip', 'youtube video', 'cinema', 'background', 'mv', 'sync',
      'видео', 'клип', 'клипы', 'синема', 'кино', 'фон',
      'відео', 'кліп', 'кліпи', 'сінема',
    ],
    action: {
      id: 'modal:theater',
      requiresTrack: true,
      label: { en: 'Open in Zen Theater', ru: 'Открыть в Zen Theater', uk: 'Відкрити в Zen Theater' },
    },
  },
  {
    id: 'car-mode',
    category: 'player',
    mood: 'vibe',
    icon: 'car',
    title: {
      en: 'Car Mode (Drive UI)',
      ru: 'Режим Авто (Car Mode)',
      uk: 'Режим Авто (Car Mode)',
    },
    summary: {
      en: 'Oversized high-contrast buttons for safe, glanceable control while driving.',
      ru: 'Крупные контрастные кнопки и минимум текста для безопасного управления в дороге.',
      uk: 'Великі контрастні кнопки й мінімум тексту для зручного керування в дорозі.',
    },
    description: {
      en: 'Turns the whole screen into a dark, glare-free dashboard with huge Previous / Play-Pause / Next / Like controls and crisp track info so you can operate playback with one quick glance.',
      ru: 'Превращает экран в тёмную контрастную панель без бликов с огромными кнопками Назад / Пауза / Вперёд / Лайк и крупным названием трека, чтобы не отвлекаться от дороги.',
      uk: 'Перетворює екран на темну контрастну панель із величезними кнопками Назад / Пауза / Вперед / Лайк та великою назвою треку для зручності в дорозі.',
    },
    whereDesktop: {
      en: 'Command Palette (Ctrl+K) → Car Mode, or the Car icon inside Zen Theater.',
      ru: 'Быстрая палитра (Ctrl+K) → «Режим Авто» или иконка машины в Zen Theater.',
      uk: 'Швидка палітра (Ctrl+K) → «Режим Авто» або іконка авто в Zen Theater.',
    },
    whereMobile: {
      en: 'Top-right Menu popover → Car Mode, or the Car icon inside Zen Theater.',
      ru: 'Меню в правом верхнем углу → «Режим Авто» или иконка авто в Zen Theater.',
      uk: 'Меню у правому верхньому куті → «Режим Авто» або іконка авто в Zen Theater.',
    },
    tip: {
      en: 'Press Esc on desktop or tap the exit button in the top corner to jump right back where you left off.',
      ru: 'Выйти можно одной кнопкой вверху или клавишей Esc — воспроизведение не прервётся.',
      uk: 'Вийти можна однією кнопкою зверху або клавішею Esc — музика не зупиниться.',
    },
    keywords: [
      'car', 'drive', 'driving', 'auto', 'big buttons', 'dashboard', 'road',
      'авто', 'режим авто', 'машина', 'дорога', 'крупные кнопки', 'за рулём',
      'авто', 'режим авто', 'дорога', 'великі кнопки',
    ],
    action: {
      id: 'modal:car-mode',
      label: { en: 'Launch Car Mode', ru: 'Включить Режим Авто', uk: 'Увімкнути Режим Авто' },
    },
  },
  {
    id: 'mini-player',
    category: 'player',
    mood: 'settings',
    icon: 'monitor',
    title: {
      en: 'Floating Mini-Player (Desktop App)',
      ru: 'Плавающий мини-плеер поверх окон (ПК)',
      uk: 'Плаваючий міні-плеєр поверх вікон (ПК)',
    },
    summary: {
      en: 'Compact always-on-top window in the Tauri Windows app that follows you over games & work.',
      ru: 'Компактное окно «поверх всех окон» в десктопном приложении MONOLITH (Tauri).',
      uk: 'Компактне вікно «поверх усіх вікон» у десктопному застосунку MONOLITH (Tauri).',
    },
    description: {
      en: 'Exclusive to the native Desktop app (Tauri). Detaches a sleek floating mini-bar (`Always on Top`) showing current track, cover, synced progress, like and play/skip buttons right over your browser, IDE or fullscreen borderless game.',
      ru: 'Фишка нативного ПК-приложения MONOLITH (Tauri). Открывает компактную полоску поверх всех окон с обложкой, названием, прогрессом, лайком и кнопками управления — удобно во время работы, учёбы или игр.',
      uk: 'Фішка нативного ПК-застосунку MONOLITH (Tauri). Відкриває компактне віконце поверх усіх вікон з обкладинкою, назвою, прогресом, лайком та кнопками керування — зручно під час роботи чи ігор.',
    },
    whereDesktop: {
      en: 'Inside the Windows Desktop app: click the Mini-Player icon in the bottom Dock Player.',
      ru: 'В Windows-приложении MONOLITH: иконка мини-плеера в правом блоке Док-плеера.',
      uk: 'У Windows-застосунку MONOLITH: іконка міні-плеєра в правому блоці Док-плеєра.',
    },
    tip: {
      en: 'Grab any blank area of the mini-player to drag it to your favorite screen corner; double-click expand to jump back to the main window.',
      ru: 'Потяни за свободную область мини-плеера, чтобы перетащить его в любой угол экрана, а кнопкой разворачивания верни главное окно.',
      uk: 'Тягни за вільну область міні-плеєра, щоб перемістити його в будь-який кут екрана, а кнопкою розгортання поверни головне вікно.',
    },
    keywords: [
      'mini player', 'floating', 'always on top', 'tauri', 'desktop', 'windows', 'pip', 'overlay',
      'мини-плеер', 'поверх окон', 'плавающий', 'десктоп', 'виндовс', 'окно',
      'міні-плеєр', 'поверх вікон', 'десктоп',
    ],
    action: {
      id: 'action:install-app',
      label: { en: 'Get Desktop App', ru: 'Скачать ПК-версию', uk: 'Завантажити ПК-версію' },
    },
  },

  /* ========================== 3. SOUND & LYRICS ======================== */
  {
    id: 'dsp',
    category: 'audio',
    mood: 'studio',
    icon: 'sliders',
    title: {
      en: 'DSP FX Studio, EQ & Auto-EQ',
      ru: 'Студия DSP FX, эквалайзер и Auto-EQ',
      uk: 'Студія DSP FX, еквалайзер і Auto-EQ',
    },
    summary: {
      en: '10-band EQ, headphone Auto-EQ profiles, 8D Spatial Orbit, Vocal Cut, reverb, speed/pitch & custom presets.',
      ru: '10-полосный EQ, профили Auto-EQ под наушники, 8D Spatial Orbit, Vocal Cut, реверб, скорость/тон и свои пресеты.',
      uk: '10-смуговий EQ, профілі Auto-EQ під навушники, 8D Spatial Orbit, Vocal Cut, реверб, швидкість/тон і власні пресети.',
    },
    description: {
      en: 'Full real-time Web Audio rack running locally with zero restarts. Shape 10 bands (32 Hz – 16 kHz), pick quick sound presets or calibrated headphone Auto-EQ curves, turn on 8D Spatial Orbit, remove center vocals for karaoke (Vocal Cut), dial in lush reverb, tweak playback speed with or without pitch lock (Slowed+Reverb / Nightcore), and save your own presets.',
      ru: 'Полноценная звуковая стойка в реальном времени без перезапуска трека. Настраивай 10 полос (32 Гц – 16 кГц), выбирай пресеты или готовые профили Auto-EQ под модели наушников, включай 8D Spatial Orbit, вырезай вокал (Vocal Cut / караоке), добавляй реверберацию, меняй скорость с привязкой или без привязки тона (Slowed+Reverb / Nightcore) и сохраняй свои пресеты.',
      uk: 'Повноцінна звукова студія на льоту без переривання треку. Крути 10 смуг (32 Гц – 16 кГц), обирай пресети або профілі Auto-EQ під навушники, вмикай 8D Spatial Orbit, прибирай вокал (Vocal Cut / караоке), додавай реверб, змінюй швидкість із фіксацією чи без фіксації тону (Slowed+Reverb / Nightcore) та зберігай власні пресети.',
    },
    whereDesktop: {
      en: 'Top header → DSP / FX button, or the FX tab in the right side drawer.',
      ru: 'Верхняя шапка → кнопка «Эффекты / FX» или вкладка FX в правой панели.',
      uk: 'Верхня шапка → кнопка «Ефекти / FX» або вкладка FX у правій панелі.',
    },
    whereMobile: {
      en: 'Top-right Menu popover → DSP / FX, or the sliders button inside the player.',
      ru: 'Меню в правом верхнем углу → «Эффекты / FX» или вкладка FX в нижней шторке плеера.',
      uk: 'Меню у правому верхньому куті → «Ефекти / FX» або вкладка FX у шторці плеєра.',
    },
    tip: {
      en: 'Over-tweaked the sliders? Hit "Reset" in the top-right corner of DSP Studio to return cleanly to Original flat sound.',
      ru: 'Перекрутил ползунки? Кнопка «Сброс» вверху DSP-студии за секунду вернёт чистый оригинальный звук.',
      uk: 'Перекрутив повзунки? Кнопка «Скинути» зверху DSP-студії миттєво поверне чистий оригінальний звук.',
    },
    keywords: [
      'dsp', 'fx', 'eq', 'equalizer', 'auto-eq', 'headphones', '8d', 'spatial', 'reverb', 'vocal cut', 'karaoke', 'speed', 'pitch', 'slowed', 'nightcore', 'bass', 'preset',
      'эквалайзер', 'эффекты', 'студия', 'бас', 'реверб', '8д', 'вокал', 'караоке', 'скорость', 'тон', 'наушники', 'пресет', 'авто-eq',
      'еквалайзер', 'ефекти', 'студія', 'навушники', 'швидкість',
    ],
    action: {
      id: 'panel:dsp',
      label: { en: 'Open DSP FX Studio', ru: 'Открыть студию DSP FX', uk: 'Відкрити студію DSP FX' },
    },
  },
  {
    id: 'crossfade-autodj',
    category: 'audio',
    mood: 'studio',
    icon: 'disc',
    title: {
      en: 'Crossfade, Auto-DJ (BPM) & Auto-Gain',
      ru: 'Плавный кроссфейд, Auto-DJ (BPM) и Автогромкость',
      uk: 'Плавний кросфейд, Auto-DJ (BPM) і Автогучність',
    },
    summary: {
      en: 'Gapless transitions (0–8s), live BPM tempo matching (SYNC, 0.88–1.14x) and loudness normalizer.',
      ru: 'Переходы без пауз (0–8 с), сведение по темпу BPM (SYNC, 0.88–1.14x) и нормалайзер громкости.',
      uk: 'Переходи без пауз (0–8 с), зведення за темпом BPM (SYNC, 0.88–1.14x) і нормалайзер гучності.',
    },
    description: {
      en: 'Three smart tools on the very first card of DSP FX Studio that make any playlist flow smoothly:\n• Seamless Crossfade (0–8 sec): gently fades out the end of the current song while bringing in the start of the next one — no awkward silence or abrupt cut.\n• Auto-DJ (BPM Beatmatch, SYNC, 0.88–1.14x): detects the rhythm (BPM) of both tracks and smoothly nudges the next song’s tempo to match during the transition, like a live DJ. If two tracks have wildly different tempos, it stays safe and avoids warping the audio.\n• Auto-Gain / Normalizer (broadcast compressor): balances quiet vintage recordings and loud modern masters so you don’t have to keep reaching for the volume slider.',
      ru: 'Три умных переключателя на самой первой карточке студии DSP FX, с которыми любой плейлист звучит цельно и комфортно:\n• Плавный кроссфейд (0–8 сек): накладывает конец текущего трека на начало следующего — никакой тишины между песнями и резких обрывов.\n• Auto-DJ (BPM сведение, SYNC, 0.88–1.14x): автоматически определяет ритм (BPM) обоих треков и на время перехода плавно подгоняет темп следующего под текущий, как живой диджей. Если темпы слишком разные — бережно не искажает звук.\n• Автогромкость / Нормалайзер (вещательный компрессор): выравнивает тихие старые записи и громкие современные треки, чтобы не приходилось постоянно крутить громкость руками.',
      uk: 'Три розумні перемикачі на першій картці студії DSP FX, щоб будь-який плейлист звучав плавно й рівно:\n• Плавний кросфейд (0–8 сек): накладає кінець поточного треку на початок наступного без тиші та різкого обриву.\n• Auto-DJ (BPM зведення, SYNC, 0.88–1.14x): автоматично визначає ритм (BPM) обох треків і під час переходу плавно підганяє темп наступного під поточний, як живий діджей. Якщо темпи занадто різні — дбайливо не спотворює звук.\n• Автогучність / Нормалайзер (мовний компресор): вирівнює тихі старі записи та гучні сучасні треки, щоб не доводилося постійно крутити гучність вручну.',
    },
    whereDesktop: {
      en: 'Top header → DSP / FX button → very first card at the top of DSP Studio.',
      ru: 'Верхняя шапка → «Эффекты / FX» → самая верхняя карточка в студии DSP.',
      uk: 'Верхня шапка → «Ефекти / FX» → перша картка зверху в студії DSP.',
    },
    whereMobile: {
      en: 'Top-right Menu popover → DSP / FX → first card at the top.',
      ru: 'Меню в правом верхнем углу → «Эффекты / FX» → первая карточка сверху.',
      uk: 'Меню у правому верхньому куті → «Ефекти / FX» → перша картка зверху.',
    },
    tip: {
      en: 'Turn them ON for party mixes, running, driving and background playlists (2.5–4.5s crossfade feels super natural). Turn them OFF for concept albums with authored track transitions, podcasts, or when you want 100% untouched dynamic range without compression.',
      ru: 'Когда включать: плейлисты для вечеринок, бега, дороги и фоновой музыки (кроссфейд 2.5–4.5 с звучит максимально естественно). Когда выключать: концептуальные альбомы с авторскими переходами, подкасты или когда хочется 100% оригинальную динамику без компрессии.',
      uk: 'Коли вмикати: плейлисти для вечірок, бігу, дороги й фонової музики (кросфейд 2.5–4.5 с звучить найбільш природно). Коли вимикати: концептуальні альбоми з авторськими переходами, подкасти або якщо хочеться 100% оригінальну динаміку без компресії.',
    },
    keywords: [
      'crossfade', 'gapless', 'transition', 'fade', 'auto-dj', 'autodj', 'dj', 'bpm', 'beatmatch', 'tempo', 'sync', '0.88', '1.14', 'auto-gain', 'autogain', 'normalizer', 'normalize', 'loudness', 'compressor', 'volume leveling', 'dynamics',
      'кроссфейд', 'плавный переход', 'без пауз', 'авто-dj', 'автодиджей', 'диджей', 'бпм', 'сведение', 'темп', 'ритм', 'синк', 'автогромкость', 'нормалайзер', 'нормализация', 'компрессор', 'выравнивание громкости', 'динамика',
      'кросфейд', 'плавний перехід', 'зведення', 'автогучність', 'зрівнювання гучності', 'вирівнювання гучності', 'нормалайзер', 'компресор',
    ],
    action: {
      id: 'panel:dsp',
      label: { en: 'Open Crossfade & Auto-DJ', ru: 'Настроить в DSP FX', uk: 'Налаштувати в DSP FX' },
    },
  },
  {
    id: 'dsp-ambience-tools',
    category: 'audio',
    mood: 'studio',
    icon: 'cloud-rain',
    title: {
      en: 'Ambience, A-B Loop, WAV Clip & Sleep Timer',
      ru: 'Эмбиент, петля A-B, WAV-клип, Таймер сна и Качество',
      uk: 'Ембієнт, петля A-B, WAV-кліп, Таймер сну та Якість',
    },
    summary: {
      en: '5 offline background soundscapes, A–B loop with WAV export, Sleep Timer, audio quality & Wi-Fi cache.',
      ru: '5 офлайн-слоёв фона (дождь, винил, камин…), петля A–B с экспортом в WAV, таймер сна и качество потока.',
      uk: '5 офлайн-шарів фону (дощ, вініл, камін…), петля A–B з експортом у WAV, таймер сну та якість потоку.',
    },
    description: {
      en: 'Extra utility tools inside DSP FX Studio: mix procedural offline ambience (Rain, Vinyl crackle, Brown noise, Train, Fireplace) over any song; set an A–B loop and export that processed segment as a WAV file; schedule a Sleep Timer (minutes or stop after current track); and choose stream audio quality (High / Data Saver 64K) plus Wi-Fi auto-cache for likes.',
      ru: 'Дополнительные инструменты в студии DSP FX: 5 процедурных фоновых слоёв, работающих даже офлайн (Дождь, Винил, Brown noise, Поезд, Камин); петля A–B с экспортом обработанного отрывка в WAV; Таймер сна (по минутам или до конца трека); выбор качества потока (Высокое / Экономия 64K) и авто-кэш лайков по Wi-Fi.',
      uk: 'Додаткові інструменти всередині студії DSP FX: 5 процедурних фонових шарів, що працюють навіть офлайн (Дощ, Вініл, Brown noise, Поїзд, Камін); петля A–B з експортом обробленого фрагмента у WAV; Таймер сну (у хвилинах або до кінця треку); вибір якості потоку та авто-кеш лайків по Wi-Fi.',
    },
    whereDesktop: {
      en: 'Open DSP / FX drawer (top header) and scroll through the studio cards.',
      ru: 'Открой панель «Эффекты / FX» (в шапке) и пролистай карточки ниже.',
      uk: 'Відкрий панель «Ефекти / FX» (у шапці) і прогорни картки нижче.',
    },
    tip: {
      en: 'All 5 ambience layers are synthesized procedurally by Web Audio — they consume zero internet traffic and keep playing offline.',
      ru: 'Все 5 слоёв эмбиента генерируются локально через Web Audio — они не тратят интернет и работают в самолёте или офлайне.',
      uk: 'Усі 5 шарів ембієнту генеруються локально через Web Audio — нуль трафіку й повна робота в офлайні.',
    },
    keywords: [
      'ambience', 'rain', 'vinyl', 'brown noise', 'train', 'fireplace', 'ab loop', 'loop', 'wav', 'export', 'clip', 'sleep timer', 'quality', '64k', 'data saver', 'wifi',
      'эмбиент', 'дождь', 'винил', 'шум', 'поезд', 'камин', 'петля', 'отрывок', 'фрагмент', 'таймер сна', 'сон', 'качество', 'экономия', 'экспорт',
      'ембієнт', 'дощ', 'вініл', 'поїзд', 'камін', 'таймер сну', 'якість', 'експорт',
    ],
    action: {
      id: 'panel:dsp',
      label: { en: 'Open Studio Tools', ru: 'Открыть инструменты DSP', uk: 'Відкрити інструменти DSP' },
    },
  },
  {
    id: 'lyrics',
    category: 'audio',
    mood: 'studio',
    icon: 'lyrics',
    title: {
      en: 'Live Lyrics & Instant Translation',
      ru: 'Живая лирика и мгновенный перевод',
      uk: 'Жива лірика та миттєвий переклад',
    },
    summary: {
      en: 'Time-synced lyrics from LRCLIB with click-to-seek, timing offset tweak and one-tap translation.',
      ru: 'Синхронный текст LRCLIB с перемоткой по строке, подстройкой тайминга и переводом в один клик.',
      uk: 'Синхронний текст LRCLIB із перемоткою по рядку, корекцією таймінгу та перекладом в один клік.',
    },
    description: {
      en: 'Follow every line highlighted in real time as the song plays. Tap any line to jump straight to that moment, fine-tune the sync offset per track if an upload starts early/late, translate the whole song into your language, or send favorite lines straight into Share Card Studio.',
      ru: 'Следи за подсветкой строк в реальном времени. Нажми на любую строчку, чтобы перемотать прямо к ней; если текст слегка спешит или отстаёт — подкрути сдвиг тайминга (он запомнится для трека). Доступен мгновенный перевод и отправка выбранных строк в Share Card.',
      uk: 'Стеж за підсвічуванням рядків у реальному часі. Торкнися будь-якого рядка для миттєвого перемотування; якщо текст трохи поспішає або відстає — підлаштуй зсув (зберігається для треку). Є миттєвий переклад і відправка цитат у Share Card.',
    },
    whereDesktop: {
      en: 'Dock Player → Lyrics icon (right side drawer → Lyrics tab), or inside Zen Theater.',
      ru: 'Док-плеер → иконка текста (правая панель → вкладка «Текст»), а также в Zen Theater.',
      uk: 'Док-плеєр → іконка тексту (права панель → вкладка «Лірика»), а також у Zen Theater.',
    },
    whereMobile: {
      en: 'Inside Zen Theater → Lyrics button, or the Lyrics tab in the player bottom drawer.',
      ru: 'Внутри Zen Theater → кнопка «Текст» или вкладка в нижней шторке плеера.',
      uk: 'Усередині Zen Theater → кнопка «Лірика» або вкладка в нижній шторці плеєра.',
    },
    tip: {
      en: 'Your custom timing offset is saved per track ID in localStorage and stays synced between the side drawer and Zen Theater.',
      ru: 'Сдвиг тайминга сохраняется отдельно для каждого трека и автоматически применяется и в боковой панели, и в Zen Theater.',
      uk: 'Зсув таймінгу зберігається окремо для кожного треку й синхронізується між бічною панеллю та Zen Theater.',
    },
    keywords: [
      'lyrics', 'synced', 'lrc', 'lrclib', 'translate', 'translation', 'offset', 'timing', 'sing', 'quote',
      'лирика', 'текст', 'слова', 'перевод', 'синхронный', 'тайминг', 'сдвиг', 'цитата',
      'лірика', 'переклад', 'зсув', 'рядки',
    ],
    action: {
      id: 'panel:lyrics',
      label: { en: 'Open Lyrics Panel', ru: 'Открыть лирику', uk: 'Відкрити лірику' },
    },
  },
  {
    id: 'queue',
    category: 'audio',
    mood: 'studio',
    icon: 'queue',
    shortcut: 'Q',
    title: {
      en: 'Queue, History & Auto-Radio',
      ru: 'Очередь, история и Авто-радио',
      uk: 'Черга, історія та Авто-радіо',
    },
    summary: {
      en: 'Drag-and-drop Up Next order, recently played history, save queue as playlist & endless Auto-Radio.',
      ru: 'Перетаскивание треков, история прослушиваний, сохранение очереди в плейлист и бесконечное Авто-радио.',
      uk: 'Перетягування треків, історія прослуховувань, збереження черги у плейлист і нескінченне Авто-радіо.',
    },
    description: {
      en: 'See everything coming up next and reorder tracks by dragging the handle or using arrow buttons. Flip to the History tab to replay anything you just heard, save the entire queue into a new playlist in one click, and keep Auto-Radio on so music never stops when the queue ends.',
      ru: 'Управляй порядком ближайших треков перетаскиванием за иконку слева или стрелками. Переключайся на «Историю», чтобы вернуть недавний трек, сохраняй всю очередь как новый плейлист в один клик и держи включённым «Авто-радио» — оно подберёт похожие треки, когда список закончится.',
      uk: 'Керуй порядком треків перетягуванням або стрілками. Перемикайся на «Історію», щоб повернути недавню пісню, зберігай усю чергу в новий плейлист одним кліком і залишай увімкненим «Авто-радіо» — музика не зупиниться наприкінці списку.',
    },
    whereDesktop: {
      en: 'Press Q or click the Queue icon in the bottom Dock Player.',
      ru: 'Нажми Q или иконку очереди в Док-плеере.',
      uk: 'Натисни Q або іконку черги в Док-плеєрі.',
    },
    whereMobile: {
      en: 'Inside Zen Theater → Queue button (opens bottom drawer).',
      ru: 'Внутри Zen Theater → кнопка очереди (откроет нижнюю шторку).',
      uk: 'Усередині Zen Theater → кнопка черги (відкриє нижню шторку).',
    },
    tip: {
      en: 'When a great Auto-Radio session happens, hit "Save as Playlist" right in the Queue header before closing.',
      ru: 'Сложилась удачная подборка в Авто-радио? Нажми «Сохранить в плейлист» прямо в шапке очереди.',
      uk: 'Вийшла класна добірка в Авто-радіо? Тисни «Зберегти в плейлист» просто в шапці черги.',
    },
    keywords: [
      'queue', 'up next', 'history', 'auto-radio', 'autoplay', 'reorder', 'drag', 'save queue',
      'очередь', 'история', 'авто-радио', 'авторадио', 'порядок', 'перетащить', 'следующий',
      'черга', 'історія', 'авто-радіо', 'порядок',
    ],
    action: {
      id: 'panel:queue',
      label: { en: 'Open Queue', ru: 'Открыть очередь', uk: 'Відкрити чергу' },
    },
  },

  /* ======================== 4. LIBRARY & FILES ========================= */
  {
    id: 'library',
    category: 'library',
    mood: 'vault',
    icon: 'library',
    shortcut: 'L (like)',
    title: {
      en: 'Library (Vault), Likes & Filters',
      ru: 'Медиатека, лайки и фильтры',
      uk: 'Медіатека, лайки та фільтри',
    },
    summary: {
      en: 'Your saved collection organized by All, Liked, Offline, Local files and Followed Artists.',
      ru: 'Твоя коллекция с вкладками: все треки, любимые, офлайн, локальные файлы и любимые артисты.',
      uk: 'Твоя колекція з вкладками: усі треки, вподобані, офлайн, локальні файли й улюблені артисти.',
    },
    description: {
      en: 'Every track you like, import locally or cache offline lives in your Library Vault. Quickly filter between All tracks, Liked favorites, Offline-ready audio, Local disk imports and Followed Artists — all searchable and synced to the cloud when signed in.',
      ru: 'Все лайкнутые, загруженные с диска и сохранённые офлайн треки собираются в твоей Медиатеке. Переключай фильтры (Все / Любимые / Офлайн / Локальные / Артисты), ищи по коллекции и запускай воспроизведение без задержек.',
      uk: 'Усі вподобані, локальні та кешовані офлайн треки зберігаються в Медіатеці. Перемикай фільтри (Усі / Вподобані / Офлайн / Локальні / Артисти), шукай у колекції та синхронізуй її з хмарою після входу.',
    },
    whereDesktop: {
      en: 'Left Sidebar → Library.',
      ru: 'Левая панель → «Библиотека» (Медиатека).',
      uk: 'Ліва панель → «Бібліотека» (Медіатека).',
    },
    whereMobile: {
      en: 'Bottom navigation bar → Library tab.',
      ru: 'Нижняя панель → вкладка «Библиотека».',
      uk: 'Нижня панель → вкладка «Бібліотека».',
    },
    tip: {
      en: 'Press L while listening on desktop to like or unlike the current track instantly.',
      ru: 'На ПК жми клавишу L, чтобы мгновенно лайкнуть или убрать лайк с текущего трека.',
      uk: 'На ПК тисни клавішу L, щоб миттєво вподобати або прибрати лайк із поточного треку.',
    },
    keywords: [
      'library', 'vault', 'likes', 'liked', 'favorites', 'collection', 'artists', 'filter',
      'библиотека', 'медиатека', 'лайки', 'любимые', 'избранное', 'коллекция', 'фильтры',
      'бібліотека', 'медіатека', 'вподобані', 'улюблені', 'колекція',
    ],
    action: {
      id: 'page:library',
      label: { en: 'Open Library', ru: 'Открыть Медиатеку', uk: 'Відкрити Медіатеку' },
    },
  },
  {
    id: 'playlists',
    category: 'library',
    mood: 'vault',
    icon: 'playlists',
    title: {
      en: 'Playlists & Collaborative Lists',
      ru: 'Плейлисты и совместные плейлисты',
      uk: 'Плейлисти та спільні плейлисти',
    },
    summary: {
      en: 'Create, sort, deduplicate, share via link or edit live together with friends (Collab).',
      ru: 'Создание, сортировка, удаление дубликатов, шеринг ссылкой и live-редактирование с друзьями.',
      uk: 'Створення, сортування, видалення дублікатів, шеринг посиланням і спільне редагування з друзями.',
    },
    description: {
      en: 'Build custom playlists with drag-and-drop manual ordering, in-playlist search, sorting (manual, date, title, artist, BPM, duration), one-click duplicate cleanup, full-playlist offline caching and shareable links. Turn any playlist into a Collaborative Playlist so signed-in friends can add tracks together in real time.',
      ru: 'Создавай свои плейлисты с ручной сортировкой перетаскиванием, поиском внутри, сортировкой (по дате, названию, артисту, BPM, длительности), удалением дубликатов в один клик, скачиванием всего плейлиста офлайн и ссылкой «Поделиться». Любой плейлист можно сделать совместным (Collab) и собирать с друзьями в реальном времени.',
      uk: 'Створюй плейлисти з ручним перетягуванням, пошуком усередині, сортуванням (за датою, назвою, артистом, BPM, тривалістю), очищенням дублікатів в один клік, офлайн-завантаженням і посиланням для друзів. Будь-який плейлист можна зробити спільним (Collab) і наповнювати разом у реальному часі.',
    },
    whereDesktop: {
      en: 'Left Sidebar → Playlists (plus quick shortcuts to each playlist underneath).',
      ru: 'Левая панель → «Плейлисты» (и быстрый список плейлистов прямо под навигацией).',
      uk: 'Ліва панель → «Плейлисти» (і швидкий список плейлистів просто під навігацією).',
    },
    whereMobile: {
      en: 'Bottom navigation bar → Playlists tab.',
      ru: 'Нижняя панель → вкладка «Плейлисты».',
      uk: 'Нижня панель → вкладка «Плейлисти».',
    },
    tip: {
      en: 'Accidentally hid a system playlist? A "Restore Default Mixes" button appears automatically in the Playlists header.',
      ru: 'Случайно скрыл системный микс? В шапке «Плейлистов» автоматически появится кнопка восстановления стандартных подборок.',
      uk: 'Випадково приховав системний мікс? У шапці «Плейлистів» одразу з’явиться кнопка відновлення стандартних добірок.',
    },
    keywords: [
      'playlist', 'playlists', 'collab', 'collaborative', 'shared', 'duplicates', 'sort', 'bpm', 'reorder', 'link',
      'плейлист', 'плейлисты', 'совместный', 'коллаб', 'дубликаты', 'сортировка', 'поделиться',
      'плейлисти', 'спільний', 'дублікати', 'сортування',
    ],
    action: {
      id: 'page:playlists',
      label: { en: 'Open Playlists', ru: 'Открыть Плейлисты', uk: 'Відкрити Плейлисти' },
    },
  },
  {
    id: 'playlist-import',
    category: 'library',
    mood: 'vault',
    icon: 'download',
    title: {
      en: 'Import from Spotify, SoundCloud, YouTube & CSV',
      ru: 'Импорт из Spotify, SoundCloud, YouTube и CSV',
      uk: 'Імпорт зі Spotify, SoundCloud, YouTube та CSV',
    },
    summary: {
      en: 'Bring existing playlists over with automatic track matching and unmatched summary.',
      ru: 'Перенос готовых подборок по ссылке или из текстового/CSV-файла с автоподбором треков.',
      uk: 'Перенесення готових добірок за посиланням або з текстового/CSV-файлу з автопідбором треків.',
    },
    description: {
      en: 'Moving from another service? Paste a public YouTube, Spotify or SoundCloud playlist URL — or paste a plain text list / upload a `.csv` or `.txt` export. MONOLITH previews the tracks, lets you rename the playlist, matches each song automatically and shows a clean summary of anything skipped.',
      ru: 'Переезжаешь с другого сервиса? Вставь ссылку на публичный плейлист YouTube, Spotify или SoundCloud — либо загрузи `.csv` / `.txt` список треков. MONOLITH покажет превью, автоматически подберёт аудио для каждой песни и покажет отчёт, если что-то не нашлось.',
      uk: 'Переходиш з іншого сервісу? Встав посилання на публічний плейлист YouTube, Spotify чи SoundCloud — або завантаж `.csv` / `.txt` список треків. MONOLITH покаже прев’ю, автоматично знайде аудіо для кожної пісні й сформує звіт.',
    },
    whereDesktop: {
      en: 'Playlists page → top-right "Import YT / Spotify" button.',
      ru: 'Раздел «Плейлисты» → кнопка импорта вверху справа.',
      uk: 'Розділ «Плейлисти» → кнопка імпорту зверху праворуч.',
    },
    tip: {
      en: 'Make sure the Spotify or SoundCloud playlist is set to Public — private links cannot be read without your account token. For private lists, paste tracks via Text/CSV!',
      ru: 'Для импорта по ссылке плейлист должен быть публичным. Приватные списки легко перенести через вкладку Text / CSV.',
      uk: 'Для імпорту за посиланням плейлист має бути публічним. Приватні добірки легко перенести через вкладку Text / CSV.',
    },
    keywords: [
      'import', 'spotify', 'soundcloud', 'youtube playlist', 'csv', 'txt', 'transfer', 'migrate',
      'импорт', 'спотифай', 'саундклауд', 'перенос', 'перенести', 'ссылка', 'файл',
      'імпорт', 'спотіфай', 'саундклауд', 'перенесення',
    ],
    action: {
      id: 'page:playlists',
      label: { en: 'Go to Import', ru: 'Перейти к импорту', uk: 'Перейти до імпорту' },
    },
  },
  {
    id: 'offline-cache',
    category: 'library',
    mood: 'vault',
    icon: 'wifi-off',
    title: {
      en: 'Offline Cache & Auto-Save',
      ru: 'Офлайн-кэш и авто-сохранение',
      uk: 'Офлайн-кеш та автозбереження',
    },
    summary: {
      en: 'Pin tracks or whole playlists to device storage and keep listening with zero internet.',
      ru: 'Сохраняй треки и целые плейлисты в память устройства и слушай вообще без интернета.',
      uk: 'Зберігай треки й цілі плейлисти в пам’ять пристрою та слухай взагалі без інтернету.',
    },
    description: {
      en: 'MONOLITH separates Pinned Offline tracks (never evicted automatically) from smart Auto-Cache (keeps recently streamed songs ready). You can download entire playlists in one tap, turn on "Auto-cache likes on Wi-Fi" inside DSP Studio, see exact MB usage and clear auto-cache anytime. When you go offline, an amber banner jumps straight to playable tracks.',
      ru: 'MONOLITH разделяет закреплённые офлайн-треки (не удаляются сами) и умный авто-кэш (сохраняет недавно прослушанное). Можно скачивать целые плейлисты, включить авто-кэш лайков по Wi-Fi в DSP-студии, следить за занятым местом и чистить авто-кэш в один клик. При потере сети появится баннер с быстрым переходом в Офлайн.',
      uk: 'MONOLITH розділяє закріплені офлайн-треки (не видаляються самі) та розумний авто-кеш (зберігає нещодавно прослухане). Можна завантажувати цілі плейлисти, увімкнути авто-кеш лайків по Wi-Fi в DSP-студії та контролювати обсяг пам’яті. Без мережі з’явиться банер швидкого переходу в Офлайн.',
    },
    whereDesktop: {
      en: 'Library → Offline tab (or click the download icon on any track / playlist / Dock Player).',
      ru: '«Библиотека» → вкладка «Офлайн» (или иконка загрузки на треке, плейлисте или в Док-плеере).',
      uk: '«Бібліотека» → вкладка «Офлайн» (або іконка завантаження на треку, плейлисті чи в Док-плеєрі).',
    },
    tip: {
      en: 'Open MONOLITH online at least once after updates so the PWA Service Worker refreshes all offline shell files automatically.',
      ru: 'Открывай MONOLITH онлайн хотя бы раз после обновления — Service Worker сам обновит файлы для запуска без сети.',
      uk: 'Відкрий MONOLITH онлайн хоча б раз після оновлення — Service Worker сам оновить файли оболонки для запуску без мережі.',
    },
    keywords: [
      'offline', 'cache', 'download', 'save', 'pinned', 'airplane', 'no internet', 'storage', 'wifi',
      'офлайн', 'оффлайн', 'кэш', 'кеш', 'скачать', 'без интернета', 'память', 'сохранить', 'самолёт',
      'офлайн', 'кеш', 'завантажити', 'без інтернету', 'пам’ять',
    ],
    action: {
      id: 'page:library-offline',
      label: { en: 'Open Offline Vault', ru: 'Открыть Офлайн-вкладку', uk: 'Відкрити Офлайн-вкладку' },
    },
  },
  {
    id: 'local-drop',
    category: 'library',
    mood: 'vault',
    icon: 'upload',
    title: {
      en: 'Local Drop (Your Audio Files)',
      ru: 'Local Drop (свои аудиофайлы)',
      uk: 'Local Drop (власні аудіофайли)',
    },
    summary: {
      en: 'Drag and drop MP3, WAV, OGG, FLAC or M4A with ID3 cover tags, waveform & full DSP.',
      ru: 'Перетащи MP3, WAV, OGG, FLAC или M4A: чтение ID3-тегов, генерация волны, хранение в IndexedDB.',
      uk: 'Перетягни MP3, WAV, OGG, FLAC або M4A: читання ID3-тегів, генерація хвилі, збереження в IndexedDB.',
    },
    description: {
      en: 'Play your own lossless masters, demos or rare unreleased tracks straight in MONOLITH. Files are parsed locally for ID3 tags, album art and waveform, stored safely inside your browser’s IndexedDB Vault (never uploaded to any server), and get the full 10-band EQ, 8D and visualizers.',
      ru: 'Слушай собственные lossless-файлы, демки или редкие треки прямо в MONOLITH. Файлы разбираются локально (ID3-теги, обложка, волна) и хранятся в IndexedDB прямо на устройстве — ничего никуда не загружается. Полностью поддерживаются 10-полосный EQ, 8D и визуализаторы.',
      uk: 'Слухай власні lossless-файли, демки чи рідкісні треки прямо в MONOLITH. Файли обробляються локально (ID3-теги, обкладинка, хвиля) і зберігаються в IndexedDB на пристрої — нічого не відправляється на сервер. Працюють усі DSP-ефекти та візуалізатори.',
    },
    whereDesktop: {
      en: 'Left Sidebar → Local Files — or simply drop audio files onto ANY screen in MONOLITH!',
      ru: 'Левая панель → «Локальные файлы» — или просто перетащи файл в ЛЮБОЕ место окна MONOLITH!',
      uk: 'Ліва панель → «Локальні файли» — або просто перетягни файл у БУДЬ-ЯКЕ місце вікна MONOLITH!',
    },
    whereMobile: {
      en: 'Bottom navigation bar → Local tab → tap the drop zone to pick files from your phone.',
      ru: 'Нижняя панель → вкладка «Файлы» → нажми на зону загрузки, чтобы выбрать аудио с телефона.',
      uk: 'Нижня панель → вкладка «Файли» → торкнися зони завантаження, щоб обрати аудіо з телефону.',
    },
    tip: {
      en: 'Global window drag-and-drop works from any tab on desktop: drop a track and it imports, queues and starts playing right away.',
      ru: 'Глобальный drag-and-drop на ПК работает даже из «Обзора» или «Плейлистов»: бросил файл в окно — он сразу импортируется и заиграет.',
      uk: 'Глобальний drag-and-drop на ПК працює з будь-якої вкладки: кинув файл у вікно — він одразу імпортується й заграє.',
    },
    keywords: [
      'local', 'drop', 'files', 'mp3', 'wav', 'flac', 'ogg', 'm4a', 'lossless', 'id3', 'indexeddb', 'drag', 'upload',
      'локальные', 'файлы', 'перетащить', 'своя музыка', 'загрузить', 'флак', 'мп3',
      'локальні', 'власні файли', 'перетягнути',
    ],
    action: {
      id: 'page:local-drop',
      label: { en: 'Open Local Drop', ru: 'Открыть Local Drop', uk: 'Відкрити Local Drop' },
    },
  },

  /* ============================= 5. SOCIAL ============================= */
  {
    id: 'jam',
    category: 'social',
    mood: 'party',
    icon: 'radio',
    title: {
      en: 'MONOLITH Jam (Listen Together)',
      ru: 'MONOLITH Jam (совместные комнаты)',
      uk: 'MONOLITH Jam (спільні кімнати)',
    },
    summary: {
      en: 'Real-time synced rooms with shared queue, live chat, emoji drop reactions & vote-to-skip.',
      ru: 'Синхронное прослушивание с друзьями: общая очередь, чат, эмодзи-реакции, голосование за скип и авто-возврат.',
      uk: 'Синхронне прослуховування з друзями: спільна черга, чат, емодзі-реакції, голосування за пропуск і автоповернення.',
    },
    description: {
      en: 'Start a live Jam room and invite friends by room code or link. Everyone hears the same track at the same second. Search and add songs to the shared queue, chat live, pop floating emoji reactions on drops, vote to skip tracks by room majority, and toggle whether guests can control playback or only add songs.',
      ru: 'Создай live-комнату Jam и позови друзей по коду или инвайт-ссылке — все услышат один и тот же трек секунда в секунду. Добавляйте треки в общую очередь, общайтесь в чате, кидайте всплывающие эмодзи-реакции на дропах, голосуйте за пропуск трека, а хост может выбрать права гостей (полное управление или только очередь).',
      uk: 'Створи live-кімнату Jam і запроси друзів за кодом чи посиланням — усі слухають один трек секунда в секунду. Додавайте треки в спільну чергу, спілкуйтесь у чаті, надсилайте емодзі-реакції, голосуйте за пропуск, а хост може обмежити права гостей лише додаванням до черги.',
    },
    whereDesktop: {
      en: 'Top header → Jam button (turns into a live listener pill while inside a room).',
      ru: 'Верхняя шапка → кнопка «Джем» (в активной комнате показывает счётчик слушателей).',
      uk: 'Верхня шапка → кнопка «Джем» (в активній кімнаті показує лічильник слухачів).',
    },
    whereMobile: {
      en: 'Top-right Menu popover → Jam (with glowing dot badge when active or rejoinable).',
      ru: 'Меню в правом верхнем углу → «Джем» (с пульсирующей точкой, когда комната активна).',
      uk: 'Меню у правому верхньому куті → «Джем» (із пульсуючою крапкою, коли кімната активна).',
    },
    tip: {
      en: 'Accidentally refreshed the page? A "Return to Jam" pill automatically appears in the header so you can jump right back into your live room! If a browser blocks autoplay, hit "Tap to Sync Audio".',
      ru: 'Случайно обновил вкладку? В шапке появится кнопка «Вернуться в Jam» с авто-возвратом в активную комнату! Если браузер заблокировал звук — нажми «Синхронизировать звук».',
      uk: 'Випадково оновив сторінку? У шапці з’явиться кнопка «Повернутися в Jam» для миттєвого повернення! Якщо браузер заблокував автозапуск — натисни «Синхронізувати звук».',
    },
    keywords: [
      'jam', 'room', 'listen together', 'party', 'sync', 'chat', 'reactions', 'emoji', 'vote skip', 'invite', 'rejoin', 'host',
      'джем', 'комната', 'вместе', 'чат', 'реакции', 'голосование', 'инвайт', 'вернуться', 'хост', 'вечеринка',
      'джем', 'кімната', 'разом', 'реакції', 'голосування', 'повернутися',
    ],
    action: {
      id: 'modal:jam',
      label: { en: 'Open MONOLITH Jam', ru: 'Открыть Jam', uk: 'Відкрити Jam' },
    },
  },
  {
    id: 'friends',
    category: 'social',
    mood: 'party',
    icon: 'users',
    title: {
      en: 'Friends & Taste Blend',
      ru: 'Друзья и совместный Blend',
      uk: 'Друзі та спільний Blend',
    },
    summary: {
      en: 'Add friends, see what they are spinning live and generate a shared Blend mix.',
      ru: 'Добавляй друзей, смотри их текущую активность прослушивания и создавай общий микс Blend.',
      uk: 'Додавай друзів, дивися, що вони слухають зараз, і створюй спільний мікс Blend.',
    },
    description: {
      en: 'Connect with friends using their profile handle/invite code (requires sign-in). See live listening status when activity sharing is enabled, hop into songs your friends love, and mix your tastes together with Blend.',
      ru: 'Находи друзей по профилю или коду (нужен вход в аккаунт). Смотри, что они слушают в реальном времени (если включён показ активности — его всегда можно скрыть), открывай их треки и смешивай ваши вкусы в общем миксе Blend.',
      uk: 'Додавай друзів за профілем або кодом (потрібен вхід). Дивися живу активність прослуховування (показ можна будь-коли вимкнути), вмикай їхні треки та об’єднуй ваші смаки у спільному міксі Blend.',
    },
    whereDesktop: {
      en: 'Left Sidebar → Profile menu at the bottom → Friends (BLEND).',
      ru: 'Левая панель → меню профиля внизу → «Друзья» (BLEND).',
      uk: 'Ліва панель → меню профілю внизу → «Друзі» (BLEND).',
    },
    whereMobile: {
      en: 'Top-right Menu popover → Friends.',
      ru: 'Меню в правом верхнем углу → «Друзья».',
      uk: 'Меню у правому верхньому куті → «Друзі».',
    },
    tip: {
      en: 'Want a quiet private session? Toggle public listening activity sharing inside Friends / Account anytime.',
      ru: 'Хочешь послушать музыку приватно? Публичный показ текущего трека легко выключить одним переключателем.',
      uk: 'Хочеш послухати приватно? Публічний показ поточного треку можна легко вимкнути.',
    },
    keywords: [
      'friends', 'blend', 'social', 'activity', 'presence', 'following', 'profile',
      'друзья', 'бленд', 'активность', 'профиль', 'социалка', 'совместный микс',
      'друзі', 'активність', 'профіль',
    ],
    action: {
      id: 'modal:friends',
      label: { en: 'Open Friends', ru: 'Открыть Друзей', uk: 'Відкрити Друзів' },
    },
  },
  {
    id: 'pulse',
    category: 'social',
    mood: 'party',
    icon: 'pulse',
    title: {
      en: 'MONOLITH Pulse (Listening Stats)',
      ru: 'MONOLITH Pulse (статистика)',
      uk: 'MONOLITH Pulse (статистика)',
    },
    summary: {
      en: 'Total listening time, daily streak, top tracks/artists, time-of-day chart & instant Top Mix.',
      ru: 'Время прослушивания, стрик дней, топ треков и артистов, график по времени суток и запуск Топ-микса.',
      uk: 'Час прослуховування, стрік днів, топ треків та артистів, графік за часом доби й запуск Топ-міксу.',
    },
    description: {
      en: 'Your personal year-round Wrapped. Works locally even for guests and syncs to your profile when signed in. Check your total minutes, listening streak, morning/afternoon/evening/night peaks, favorite tracks and artists, or hit Play Top Mix to spin your greatest hits.',
      ru: 'Твои личные итоги прослушивания круглый год — работают локально даже у гостей и синхронизируются с аккаунтом после входа. Показывает общее время, стрик дней, пики активности (утро/день/вечер/ночь), любимых артистов и треки — с кнопкой мгновенного запуска Топ-микса.',
      uk: 'Твоя особиста статистика цілий рік — працює локально навіть для гостей і синхронізується з акаунтом. Показує загальний час, стрік днів, піки за часом доби (ранок/день/вечір/ніч), топ треків і артистів та запускає Топ-мікс в один клік.',
    },
    whereDesktop: {
      en: 'Left Sidebar → Profile menu at the bottom → MONOLITH Pulse (or via Ctrl+K).',
      ru: 'Левая панель → меню профиля внизу → «Pulse» (или через Ctrl+K).',
      uk: 'Ліва панель → меню профілю внизу → «Pulse» (або через Ctrl+K).',
    },
    whereMobile: {
      en: 'Top-right Menu popover → Pulse.',
      ru: 'Меню в правом верхнем углу → «Pulse».',
      uk: 'Меню у правому верхньому куті → «Pulse».',
    },
    tip: {
      en: 'Click any artist inside Pulse to jump straight to their full Artist page!',
      ru: 'Нажми на любого артиста прямо внутри Pulse, чтобы сразу открыть его полную страницу.',
      uk: 'Клікни на будь-якого артиста всередині Pulse, щоб миттєво відкрити його сторінку.',
    },
    keywords: [
      'pulse', 'stats', 'statistics', 'wrapped', 'streak', 'top tracks', 'top artists', 'time', 'minutes', 'telemetry',
      'пульс', 'статистика', 'стрик', 'итоги', 'топ треков', 'время', 'график',
      'пульс', 'статистика', 'стрік', 'підсумки', 'топ треків',
    ],
    action: {
      id: 'modal:pulse',
      label: { en: 'Open Pulse Stats', ru: 'Открыть Pulse', uk: 'Відкрити Pulse' },
    },
  },
  {
    id: 'share-card',
    category: 'social',
    mood: 'party',
    icon: 'share',
    title: {
      en: 'Share Card Studio',
      ru: 'Студия карточек (Share Card)',
      uk: 'Студія карток (Share Card)',
    },
    summary: {
      en: 'Export sleek 1:1 or 9:16 Stories PNG cards with cover art & up to 4 lyric lines.',
      ru: 'Генератор стильных PNG-карточек 1:1 и 9:16 для сторис с обложкой и до 4 строк текста.',
      uk: 'Генератор стильних PNG-карток 1:1 та 9:16 для сторіз з обкладинкою і до 4 рядків тексту.',
    },
    description: {
      en: 'Turn the currently playing track into a ready-to-post visual card. Pick Square (1:1) or Story (9:16), toggle Noir Art or vivid Color Art, highlight up to 4 synced lyric lines (or cover-only mode), then copy to clipboard, download PNG, or open the native share sheet.',
      ru: 'Превращает текущий трек в красивую карточку для публикации. Выбирай формат Квадрат (1:1) или Сторис (9:16), стиль Нуар или Цветной арт, отмечай до 4 строчек из текста песни (или только обложку) — и сразу копируй в буфер, скачивай PNG или делись.',
      uk: 'Перетворює поточний трек на стильну картку для публікації. Обирай Квадрат (1:1) або Сторіз (9:16), Нуар арт чи Кольоровий арт, виділяй до 4 рядків лірики (або лише обкладинку) — і копіюй, завантажуй PNG чи ділися.',
    },
    whereDesktop: {
      en: 'Dock Player → Share Card icon, track "⋯" menu, or inside Live Lyrics.',
      ru: 'Док-плеер → иконка карточки, меню трека «⋯» или прямо из Live Lyrics.',
      uk: 'Док-плеєр → іконка картки, меню треку «⋯» або прямо з Live Lyrics.',
    },
    tip: {
      en: 'If a track has no lyrics yet, Share Card automatically crafts a clean minimalist Cover + Metadata poster.',
      ru: 'Если у трека нет текста, студия автоматически соберёт аккуратную минималистичную карточку с обложкой.',
      uk: 'Якщо текст пісні не знайдено, студія автоматично згенерує чисту картку з обкладинкою та назвою.',
    },
    keywords: [
      'share card', 'card', 'png', 'story', 'stories', 'instagram', 'telegram', 'poster', 'quote', 'noir',
      'карточка', 'студия карточек', 'сторис', 'поделиться', 'цитата', 'картинка', 'постер',
      'картка', 'студія карток', 'сторіз', 'поділитися',
    ],
    action: {
      id: 'modal:share-card',
      requiresTrack: true,
      label: { en: 'Create Share Card', ru: 'Создать карточку', uk: 'Створити картку' },
    },
  },

  /* ====================== 6. DEVICES & SETTINGS ======================== */
  {
    id: 'account-sync',
    category: 'settings',
    mood: 'settings',
    icon: 'cloud',
    title: {
      en: 'Account & Cloud Sync',
      ru: 'Аккаунт и облачная синхронизация',
      uk: 'Акаунт і хмарна синхронізація',
    },
    summary: {
      en: 'Sync library, likes, playlists, theme, language & taste profile across PC and phone.',
      ru: 'Синхронизация библиотеки, лайков, плейлистов, темы, языка и вкусов между ПК и телефоном.',
      uk: 'Синхронізація медіатеки, лайків, плейлистів, теми, мови й смаків між ПК та телефоном.',
    },
    description: {
      en: 'MONOLITH works immediately as a guest, and signing in unlocks automatic cloud backup via Firebase plus social & multi-device features: Jam rooms, Collaborative playlists, Friends & Blend, Taste Onboarding, and Connect / Handoff.',
      ru: 'Слушать музыку в MONOLITH можно сразу без регистрации, а вход в аккаунт включает облачную синхронизацию через Firebase и открывает Jam-комнаты, совместные плейлисты, Друзей, настройку вкусов и Connect / Handoff между устройствами.',
      uk: 'Слухати музику можна одразу як гість, а вхід в акаунт вмикає хмарну синхронізацію через Firebase і відкриває Jam-кімнати, спільні плейлисти, Друзів, налаштування смаків та Connect / Handoff між пристроями.',
    },
    whereDesktop: {
      en: 'Top header → Sign In button (when guest) or bottom of the Left Sidebar.',
      ru: 'Верхняя шапка → кнопка «Войти» (для гостя) или карточка профиля внизу левой панели.',
      uk: 'Верхня шапка → кнопка «Вхід» (для гостя) або профіль унизу лівої панелі.',
    },
    whereMobile: {
      en: 'Top-right Menu popover → Sign In / Cloud Sync.',
      ru: 'Меню в правом верхнем углу → кнопка «Войти».',
      uk: 'Меню у правому верхньому куті → кнопка «Увійти».',
    },
    tip: {
      en: 'Signing in merges your existing guest likes, playlists and theme seamlessly — nothing you saved earlier is lost.',
      ru: 'При входе твои гостевые лайки, плейлисты и тема аккуратно подхватятся и сохранятся в облако.',
      uk: 'Під час входу гостьові лайки, плейлисти й тема підхопляться та збережуться в хмару.',
    },
    keywords: [
      'account', 'auth', 'sign in', 'login', 'cloud', 'sync', 'firebase', 'backup', 'profile',
      'аккаунт', 'вход', 'войти', 'регистрация', 'облако', 'синхронизация', 'бэкап',
      'акаунт', 'вхід', 'увійти', 'хмара', 'синхронізація',
    ],
    action: {
      id: 'modal:auth',
      label: { en: 'Open Account / Sync', ru: 'Открыть вход / аккаунт', uk: 'Відкрити вхід / акаунт' },
    },
  },
  {
    id: 'connect-handoff',
    category: 'settings',
    mood: 'settings',
    icon: 'laptop',
    title: {
      en: 'Connect & Cross-Device Handoff',
      ru: 'Connect и Handoff (перенос между устройствами)',
      uk: 'Connect і Handoff (перенесення між пристроями)',
    },
    summary: {
      en: 'Remote-control playback on another device or take over the exact second seamlessly.',
      ru: 'Пульт управления музыкой на другом устройстве и перехват трека ровно с той же секунды.',
      uk: 'Дистанційний пульт для іншого пристрою та перехоплення треку точно з тієї самої секунди.',
    },
    description: {
      en: 'Signed in on both PC and phone? Open Connect to view your online devices: use your phone as a remote controller (pauses local audio and shows a live Remote Control Bar), or tap Take Over to move playback onto your current device at the exact timestamp. When you open another device after pausing, a Handoff banner offers one-tap resume.',
      ru: 'Открыт MONOLITH и на ПК, и на телефоне под одним аккаунтом? В окне Connect видны все твои онлайн-устройства: управляй ПК с телефона как пультом (появится нижняя панель Remote Control), или нажми «Перехватить», чтобы перенести трек на текущее устройство с точной секундой. При открытии другого устройства всплывёт баннер Handoff.',
      uk: 'Увійшов в акаунт і на ПК, і на телефоні? У вікні Connect видно всі твої онлайн-пристрої: керуй ПК із телефону як пультом або перехопи відтворення на поточний пристрій із точною секундою. При переході на інший пристрій також з’явиться банер Handoff для продовження.',
    },
    whereDesktop: {
      en: 'Dock Player / Left Sidebar device icon (visible after signing in).',
      ru: 'Иконка устройств в Док-плеере / левой панели (доступна после входа в аккаунт).',
      uk: 'Іконка пристроїв у Док-плеєрі / лівій панелі (доступна після входу).',
    },
    whereMobile: {
      en: 'Top header laptop/device icon right next to Search (visible after signing in).',
      ru: 'Иконка устройства в верхней шапке рядом с поиском (после входа в аккаунт).',
      uk: 'Іконка пристрою у верхній шапці поруч із пошуком (після входу).',
    },
    tip: {
      en: 'Both local audio and remote audio won’t overlap — taking over automatically pauses the old device first.',
      ru: 'Звук не будет дублироваться на двух устройствах: при перехвате старое устройство автоматически ставится на паузу.',
      uk: 'Звук не накладатиметься: при перехопленні попередній пристрій автоматично ставиться на паузу.',
    },
    keywords: [
      'connect', 'handoff', 'remote', 'devices', 'take over', 'pc', 'phone', 'transfer', 'control', 'resume',
      'коннект', 'хэндофф', 'пульт', 'устройства', 'перенос', 'перехват', 'телефон', 'пк', 'продолжить',
      'конект', 'пристрої', 'перенесення', 'перехоплення', 'пульт',
    ],
    action: {
      id: 'action:connect',
      requiresAuth: true,
      label: { en: 'Open Devices', ru: 'Открыть устройства', uk: 'Відкрити пристрої' },
    },
  },
  {
    id: 'theme-studio',
    category: 'settings',
    mood: 'wave',
    icon: 'palette',
    title: {
      en: 'Theme Studio & Adaptive Cover Sync',
      ru: 'Студия тем и Adaptive Cover Sync',
      uk: 'Студія тем і Adaptive Cover Sync',
    },
    summary: {
      en: '9 presets, custom HEX colors, glass blur/opacity, glow, corner radius, ambient BG & MNLTH codes.',
      ru: '9 пресетов, свои HEX-цвета, размытие стекла, свечение, радиусы, фон ambient и коды MNLTH.',
      uk: '9 пресетів, власні HEX-кольори, розмиття скла, світіння, заокруглення, фон ambient і коди MNLTH.',
    },
    description: {
      en: 'Repaint every corner of MONOLITH with zero flash on reload. Switch between 9 curated themes (including 3 Supporter editions), pick any accent/background/surface HEX colors, adjust border glow, glass blur & opacity, sharp/balanced/soft corners, radial or mesh ambient gradients, Compact Table density, and Adaptive Cover Sync (auto-matches colors to the current album art).',
      ru: 'Полная кастомизация MONOLITH без мерцания при перезагрузке. 9 готовых тем (включая 3 Supporter-темы), ручной подбор HEX-цветов акцента/фона/поверхностей, свечение рамок, размытие и прозрачность стекла, скругления, фоны radial/mesh, компактная таблица треков и Adaptive Cover Sync (авто-покраска интерфейса под обложку трека).',
      uk: 'Повна кастомізація MONOLITH без мерехтіння при перезавантаженні. 9 пресетів (зокрема 3 Supporter-теми), власні HEX-кольори, світіння рамок, розмиття й прозорість скла, заокруглення, фонові градієнти radial/mesh, компактна таблиця треків та Adaptive Cover Sync (автопідбір кольорів за обкладинкою).',
    },
    whereDesktop: {
      en: 'Left Sidebar → Profile menu at the bottom → Theme Studio (or via Ctrl+K).',
      ru: 'Левая панель → меню профиля внизу → «Студия тем» (или через Ctrl+K).',
      uk: 'Ліва панель → меню профілю внизу → «Студія тем» (або через Ctrl+K).',
    },
    whereMobile: {
      en: 'Top-right Menu popover → Theme Studio.',
      ru: 'Меню в правом верхнем углу → «Студия тем».',
      uk: 'Меню у правому верхньому куті → «Студія тем».',
    },
    tip: {
      en: 'Copy your `MNLTH:...` theme code to share a custom setup with friends, or paste someone else’s code to apply it instantly.',
      ru: 'Скопируй код темы `MNLTH:...`, чтобы поделиться своим дизайном с друзьями, или вставь чужой код для мгновенного импорта.',
      uk: 'Скопіюй код теми `MNLTH:...`, щоб поділитися стилем із друзями, або встав чужий код для миттєвого застосування.',
    },
    keywords: [
      'theme', 'studio', 'colors', 'accent', 'glass', 'blur', 'ambient', 'mesh', 'adaptive', 'cover sync', 'compact', 'preset', 'noir', 'mnlth', 'export',
      'тема', 'студия тем', 'цвета', 'акцент', 'стекло', 'размытие', 'свечение', 'оформление', 'дизайн', 'код темы', 'компактная',
      'тема', 'студія тем', 'кольори', 'скло', 'розмиття', 'оформлення',
    ],
    action: {
      id: 'modal:theme-studio',
      label: { en: 'Open Theme Studio', ru: 'Открыть Студию тем', uk: 'Відкрити Студію тем' },
    },
  },
  {
    id: 'scrobble',
    category: 'settings',
    mood: 'settings',
    icon: 'scrobble',
    title: {
      en: 'Scrobbling (ListenBrainz & Last.fm)',
      ru: 'Скробблинг (ListenBrainz и Last.fm)',
      uk: 'Скроблінг (ListenBrainz та Last.fm)',
    },
    summary: {
      en: 'Log played tracks automatically to ListenBrainz (with token validation) or Last.fm.',
      ru: 'Автоматическая отправка прослушиваний в ListenBrainz (с проверкой токена) и Last.fm.',
      uk: 'Автоматична відправка прослуховувань у ListenBrainz (із перевіркою токена) та Last.fm.',
    },
    description: {
      en: 'Keep your external listening diary up to date. Paste your ListenBrainz user token and validate it right inside the modal, or expand the advanced Last.fm section. The modal also shows your most recent submitted scrobble timestamp.',
      ru: 'Веди единую историю музыки на внешних сервисах. Вставь user-токен ListenBrainz и проверь его прямо в окне — либо раскрой расширенную настройку Last.fm. Здесь же отображается последний успешно отправленный скроббл.',
      uk: 'Синхронізуй історію прослуховувань із зовнішніми сервісами. Встав user-токен ListenBrainz та перевір його прямо у вікні або відкрий розширені налаштування Last.fm. Унизу видно час останнього скроблу.',
    },
    whereDesktop: {
      en: 'Left Sidebar → Profile menu at the bottom → Scrobbling (or via Ctrl+K).',
      ru: 'Левая панель → меню профиля внизу → «Скробблинг» (или через Ctrl+K).',
      uk: 'Ліва панель → меню профілю внизу → «Скроблінг» (або через Ctrl+K).',
    },
    whereMobile: {
      en: 'Top-right Menu popover → Scrobbling.',
      ru: 'Меню в правом верхнем углу → «Скробблинг».',
      uk: 'Меню у правому верхньому куті → «Скроблінг».',
    },
    tip: {
      en: 'Grab your ListenBrainz token quickly via the direct link to `listenbrainz.org/settings/` right inside the modal.',
      ru: 'Внутри окна есть прямая ссылка на `listenbrainz.org/settings/`, чтобы скопировать токен за пару кликов.',
      uk: 'Усередині вікна є пряме посилання на `listenbrainz.org/settings/` для швидкого копіювання токена.',
    },
    keywords: [
      'scrobble', 'scrobbling', 'listenbrainz', 'last.fm', 'lastfm', 'token', 'history', 'track log',
      'скробблинг', 'скроббл', 'ластфм', 'токен',
      'скроблінг', 'скробл', 'токен',
    ],
    action: {
      id: 'modal:scrobble',
      label: { en: 'Configure Scrobbling', ru: 'Настроить скробблинг', uk: 'Налаштувати скроблінг' },
    },
  },
  {
    id: 'stream-node',
    category: 'settings',
    mood: 'settings',
    icon: 'server',
    title: {
      en: 'Stream Node & Direct Fallback',
      ru: 'Стрим-нода (Stream Node) и резервный режим',
      uk: 'Стрім-нода (Stream Node) і резервний режим',
    },
    summary: {
      en: 'Connection status, cloud tunnel address, custom manual node URL & /api/health check.',
      ru: 'Статус подключения, адрес туннеля 24/7, ручной URL своей ноды и проверка /api/health.',
      uk: 'Статус підключення, адреса тунелю 24/7, ручний URL своєї ноди та перевірка /api/health.',
    },
    description: {
      en: 'Shows whether MONOLITH is talking to a local server, the automatic Cloud Stream Node tunnel, or your custom URL override. If a node is unreachable, MONOLITH automatically switches to Direct Fallback mode: Audius streams, LRCLIB lyrics, Local Drop and Offline Vault keep working 24/7.',
      ru: 'Показывает, к какой ноде подключён MONOLITH (локально, через автоматический облачный туннель или твой ручной URL). Если сервер недоступен, включается автономный режим: Audius, тексты LRCLIB, локальные файлы и Офлайн-кэш продолжают работать 24/7.',
      uk: 'Показує статус з’єднання з вузлом (локально, через автоматичний хмарний тунель або ручний URL). Якщо нода офлайн, MONOLITH автоматично переходить у прямий режим: Audius, тексти LRCLIB, локальні файли та Офлайн-архів працюють 24/7.',
    },
    whereDesktop: {
      en: 'Left Sidebar → Profile menu at the bottom → Node status badge (green/amber/red dot).',
      ru: 'Левая панель → меню профиля внизу → статус ноды (зелёная / жёлтая / красная точка).',
      uk: 'Ліва панель → меню профілю внизу → статус вузла (зелена / жовта / червона крапка).',
    },
    whereMobile: {
      en: 'Tap the colored status dot right next to the MONOLITH logo in the top-left header, or inside Menu.',
      ru: 'Нажми цветную точку рядом с логотипом MONOLITH слева в шапке (или в верхнем меню).',
      uk: 'Торкнися кольорової крапки біля логотипа MONOLITH ліворуч у шапці (або в меню).',
    },
    tip: {
      en: 'If you pasted a test server URL earlier, hit the Reset icon next to the field to return to the auto-published cloud node.',
      ru: 'Если раньше вводил ручной адрес сервера, нажми кнопку сброса рядом с полем, чтобы вернуться к авто-адресу.',
      uk: 'Якщо раніше задавав ручний URL, натисни кнопку скидання поруч із полем для повернення до авто-адреси.',
    },
    keywords: [
      'stream node', 'node', 'server', 'tunnel', 'health', 'url', 'offline node', 'status', 'dot', 'fallback', 'vps',
      'нода', 'стрим-нода', 'сервер', 'туннель', 'статус', 'точка', 'подключение', 'пинг',
      'стрім-нода', 'вузол', 'тунель', 'підключення', 'пінг',
    ],
    action: {
      id: 'modal:stream-node',
      label: { en: 'Check Stream Node', ru: 'Проверить ноду', uk: 'Перевірити ноду' },
    },
  },
  {
    id: 'shortcuts',
    category: 'settings',
    mood: 'settings',
    icon: 'keyboard',
    shortcut: '?',
    title: {
      en: 'Keyboard Shortcuts',
      ru: 'Горячие клавиши',
      uk: 'Гарячі клавіші',
    },
    summary: {
      en: 'Full layout-independent desktop hotkeys: Space, ←/→, ↑/↓, M, L, T, Q, Ctrl+K, ? and Esc.',
      ru: 'Удобные хоткеи на ПК (не зависят от раскладки): Space, ←/→, ↑/↓, M, L, T, Q, Ctrl+K, ? и Esc.',
      uk: 'Зручні хоткеї на ПК (не залежать від розкладки): Space, ←/→, ↑/↓, M, L, T, Q, Ctrl+K, ? та Esc.',
    },
    description: {
      en: 'Control playback without touching the mouse: Space (play/pause), ←/→ (seek ±5s), Shift+←/→ (prev/next track), ↑/↓ (volume ±5%), M (mute), L (like), T (Zen Theater), Q (Queue drawer), Ctrl+K / ⌘K (Command Palette), ? (shortcuts sheet) and Esc (close top overlay).',
      ru: 'Управляй плеером с клавиатуры даже на русской/украинской раскладке: Space (пауза), ←/→ (±5 с), Shift+←/→ (пред./след. трек), ↑/↓ (громкость ±5%), M (без звука), L (лайк), T (Zen Theater), Q (Очередь), Ctrl+K (Палитра), ? (шпаргалка) и Esc (закрыть верхнее окно).',
      uk: 'Керуй плеєром із клавіатури на будь-якій розкладці: Space (пауза), ←/→ (±5 с), Shift+←/→ (попер./наст. трек), ↑/↓ (гучність ±5%), M (вимк. звук), L (лайк), T (Zen Theater), Q (Черга), Ctrl+K (Палітра), ? (довідка) та Esc (закрити верхнє вікно).',
    },
    whereDesktop: {
      en: 'Press ? (Shift + /) anywhere outside text inputs, or open via Ctrl+K → Keyboard Shortcuts.',
      ru: 'Нажми ? (Shift + /) вне полей ввода или найди в палитре Ctrl+K.',
      uk: 'Натисни ? (Shift + /) поза полями вводу або відкрий через Ctrl+K.',
    },
    tip: {
      en: 'Shortcuts automatically pause whenever you are typing inside a search field or have a modal open.',
      ru: 'Хоткеи автоматически отключаются, пока ты печатаешь в поиске или открыто модальное окно.',
      uk: 'Хоткеї автоматично не спрацьовують, коли ти друкуєш у пошуку або відкрито модальне вікно.',
    },
    keywords: [
      'shortcuts', 'hotkeys', 'keyboard', 'keys', 'space', 'mute', 'esc', 'escape', 'bindings',
      'горячие клавиши', 'хоткеи', 'клавиатура', 'клавиши', 'шпаргалка', 'управление',
      'гарячі клавіші', 'клавіатура', 'керування',
    ],
    action: {
      id: 'modal:shortcuts',
      label: { en: 'View Shortcuts Sheet', ru: 'Открыть список клавиш', uk: 'Відкрити список клавіш' },
    },
  },
  {
    id: 'languages',
    category: 'settings',
    mood: 'wave',
    icon: 'globe',
    showLanguageSwitcher: true,
    title: {
      en: 'Interface Languages (EN / UA / RU)',
      ru: 'Языки интерфейса (EN / UA / RU)',
      uk: 'Мови інтерфейсу (EN / UA / RU)',
    },
    summary: {
      en: 'Instant full translation of the interface, tooltips and Monolitik guide with cloud sync.',
      ru: 'Мгновенное переключение между English, Українська и Русский с сохранением в облаке.',
      uk: 'Миттєве перемикання між English, Українська та Русский зі збереженням у хмарі.',
    },
    description: {
      en: 'Switch between English, Ukrainian and Russian on the fly without reloading the page or interrupting your current song. Your preference is saved locally and synced across devices when signed in.',
      ru: 'Переключай интерфейс, подсказки и весь справочник Монолитика между EN, UA и RU без перезагрузки страницы и без паузы в музыке. Выбор сохраняется локально и синхронизируется с аккаунтом.',
      uk: 'Перемикай інтерфейс, підказки й увесь довідник Монолітика між EN, UA та RU без перезавантаження та без паузи музики. Вибір зберігається локально і в хмарі.',
    },
    whereDesktop: {
      en: 'Left Sidebar → Profile menu at the bottom → EN | UA | RU switcher.',
      ru: 'Левая панель → меню профиля внизу → переключатель EN | UA | RU.',
      uk: 'Ліва панель → меню профілю внизу → перемикач EN | UA | RU.',
    },
    whereMobile: {
      en: 'Top-right Menu popover → EN | UA | RU switcher near the top.',
      ru: 'Меню в правом верхнем углу → переключатель EN | UA | RU.',
      uk: 'Меню у правому верхньому куті → перемикач EN | UA | RU.',
    },
    tip: {
      en: 'Even inside this directory, search understands keywords in all 3 languages at once — and you can flip the language live right below!',
      ru: 'Поиск в этом справочнике понимает запросы сразу на всех 3 языках — а переключить язык можно прямо здесь!',
      uk: 'Пошук у цьому довіднику розуміє запити одразу всіма 3 мовами — а перемкнути мову можна просто нижче!',
    },
    keywords: [
      'language', 'languages', 'locale', 'english', 'ukrainian', 'russian', 'en', 'ua', 'uk', 'ru', 'i18n',
      'язык', 'языки', 'локализация', 'украинский', 'русский', 'английский', 'перевод интерфейса',
      'мова', 'мови', 'локалізація', 'українська', 'англійська',
    ],
  },
  {
    id: 'install-apps',
    category: 'settings',
    mood: 'wave',
    icon: 'smartphone',
    title: {
      en: 'Install Apps (PWA, Windows & Android)',
      ru: 'Установка приложений (PWA, ПК и Android)',
      uk: 'Встановлення застосунків (PWA, ПК і Android)',
    },
    summary: {
      en: 'Run MONOLITH as a native desktop/Android app or installable PWA with auto-update alerts.',
      ru: 'Скачай Windows `.exe` (Tauri), Android `.apk` (Capacitor) или установи PWA / iOS на главный экран.',
      uk: 'Завантаж Windows `.exe` (Tauri), Android `.apk` (Capacitor) або встанови PWA / iOS на головний екран.',
    },
    description: {
      en: 'The Install modal automatically fetches the latest official GitHub release links for Windows Desktop (`.exe` with floating mini-player) and Android (`.apk`), plus step-by-step "Add to Home Screen" instructions for iOS Safari and desktop PWA install.',
      ru: 'Окно установки автоматически подтягивает свежие релизы для Windows (`.exe` с плавающим мини-плеером поверх окон) и Android (`.apk`), а также подсказывает, как установить PWA или добавить MONOLITH на экран «Домой» в iOS Safari.',
      uk: 'Вікно встановлення автоматично підтягує останні релізи для Windows (`.exe` із плаваючим міні-плеєром) та Android (`.apk`), а також показує інструкцію PWA / iOS Safari («На початковий екран»).',
    },
    whereDesktop: {
      en: 'Left Sidebar → Profile menu at the bottom → Install Apps (shown in web browser).',
      ru: 'Левая панель → меню профиля внизу → «Приложения / Установить» (в веб-версии).',
      uk: 'Ліва панель → меню профілю внизу → «Застосунки / Встановити» (у веб-версії).',
    },
    whereMobile: {
      en: 'Top-right Menu popover → Install Apps (shown in web browser).',
      ru: 'Меню в правом верхнем углу → «Приложения / Установить» (в браузере).',
      uk: 'Меню у правому верхньому куті → «Застосунки / Встановити» (у браузері).',
    },
    tip: {
      en: 'Native Windows and Android builds show a quiet update banner automatically whenever a newer release ships.',
      ru: 'В нативных версиях для Windows и Android автоматически появляется баннер обновления при выходе нового релиза.',
      uk: 'У нативних версіях Windows та Android банер оновлення з’являється автоматично при виході нового релізу.',
    },
    keywords: [
      'install', 'app', 'apps', 'pwa', 'desktop', 'windows', 'exe', 'android', 'apk', 'ios', 'safari', 'download app', 'update',
      'установка', 'установить', 'приложение', 'скачать', 'андроид', 'виндовс', 'айфон', 'обновление',
      'встановити', 'застосунок', 'завантажити', 'андроїд', 'оновлення',
    ],
    action: {
      id: 'action:install-app',
      label: { en: 'Open Install Options', ru: 'Открыть установку', uk: 'Відкрити встановлення' },
    },
  },
  {
    id: 'feedback-support',
    category: 'settings',
    mood: 'party',
    icon: 'message',
    title: {
      en: 'Feedback & Support MONOLITH',
      ru: 'Обратная связь и поддержка проекта',
      uk: 'Зворотний зв’язок і підтримка проєкту',
    },
    summary: {
      en: 'Report bugs or pitch feature ideas, and explore Supporter perks (badge + 3 exclusive themes).',
      ru: 'Отправь баг-репорт или идею фичи, а также поддержи проект (бейдж и 3 эксклюзивные темы).',
      uk: 'Повідом про баг чи запропонуй ідею, а також підтримай проєкт (бейдж і 3 ексклюзивні теми).',
    },
    description: {
      en: 'Spotted a glitch or dreamed up a cool feature? Send it directly through the Feedback form. If you want to help keep servers and development running, check out Support — Supporters receive a custom profile badge in Jam/Sidebar and unlock 3 themes (Obsidian Gold, Rose Quartz, Arctic Prism).',
      ru: 'Нашёл баг или придумал крутую идею? Отправь сообщение прямо через форму обратной связи. А если хочешь поддержать развитие и серверы MONOLITH — загляни в раздел поддержки: саппортеры получают бейдж в профиле/Jam и 3 эксклюзивные темы (Obsidian Gold, Rose Quartz, Arctic Prism).',
      uk: 'Помітив баг або маєш круту ідею? Надішли її напряму через форму зворотного зв’язку. А якщо хочеш підтримати сервери й розвиток MONOLITH — зазирни в «Підтримати»: саппортери отримують бейдж у профілі/Jam і 3 ексклюзивні теми (Obsidian Gold, Rose Quartz, Arctic Prism).',
    },
    whereDesktop: {
      en: 'Left Sidebar → Profile menu at the bottom → Bug / Idea & Support (or via Ctrl+K).',
      ru: 'Левая панель → меню профиля внизу → «Баг / Идея» и «Поддержать» (или через Ctrl+K).',
      uk: 'Ліва панель → меню профілю внизу → «Баг / Ідея» та «Підтримати» (або через Ctrl+K).',
    },
    whereMobile: {
      en: 'Top-right Menu popover → Support & Feedback.',
      ru: 'Меню в правом верхнем углу → «Поддержать» и «Баг / Идея».',
      uk: 'Меню у правому верхньому куті → «Підтримати» та «Баг / Ідея».',
    },
    tip: {
      en: 'Even short feedback like a broken track query or screen width helps us polish MONOLITH way faster!',
      ru: 'Даже короткое сообщение с названием устройства или шагами воспроизведения очень помогает улучшать MONOLITH.',
      uk: 'Навіть коротке повідомлення з моделлю пристрою або кроками відтворення дуже допомагає робити MONOLITH кращим.',
    },
    keywords: [
      'feedback', 'bug', 'idea', 'report', 'support', 'donate', 'supporter', 'badge', 'obsidian gold', 'rose quartz', 'arctic prism', 'help',
      'обратная связь', 'баг', 'идея', 'ошибка', 'поддержка', 'поддержать', 'донат', 'бейдж', 'саппортер',
      'зворотний зв’язок', 'ідея', 'помилка', 'підтримка', 'підтримати',
    ],
    action: {
      id: 'modal:feedback',
      label: { en: 'Send Feedback', ru: 'Написать отзыв / баг', uk: 'Надіслати відгук / баг' },
    },
    secondaryAction: {
      id: 'modal:support',
      label: { en: 'Support Project', ru: 'Поддержать проект', uk: 'Підтримати проєкт' },
    },
  },
];

export function getLocalizedText(text: LocalizedText, locale: Locale): string {
  return text[locale] || text.en;
}

function buildSearchHaystack(article: MonolitikArticle): string {
  const parts: string[] = [
    article.id,
    article.category,
    article.shortcut || '',
    article.title.en,
    article.title.ru,
    article.title.uk,
    article.summary.en,
    article.summary.ru,
    article.summary.uk,
    article.description.en,
    article.description.ru,
    article.description.uk,
    article.whereDesktop.en,
    article.whereDesktop.ru,
    article.whereDesktop.uk,
    article.tip.en,
    article.tip.ru,
    article.tip.uk,
    ...article.keywords,
  ];
  if (article.whereMobile) {
    parts.push(article.whereMobile.en, article.whereMobile.ru, article.whereMobile.uk);
  }
  return parts.join(' ').toLowerCase();
}

const SEARCH_INDEX = new Map<string, string>(
  MONOLITIK_CATALOG.map((a) => [a.id, buildSearchHaystack(a)])
);

/**
 * Filter articles by category and multi-word query across all 3 languages (en, ru, uk).
 * Ranks exact title/keyword hits ahead of description hits.
 */
export function filterMonolitikCatalog(
  query: string,
  category: GuideFilterId
): MonolitikArticle[] {
  const trimmed = query.trim().toLowerCase();
  const tokens = trimmed ? trimmed.split(/\s+/).filter(Boolean) : [];

  const matched = MONOLITIK_CATALOG.filter((article) => {
    if (category !== 'all' && article.category !== category) return false;
    if (tokens.length === 0) return true;
    const haystack = SEARCH_INDEX.get(article.id) || '';
    return tokens.every((tok) => haystack.includes(tok));
  });

  if (tokens.length === 0) return matched;

  const scoreArticle = (a: MonolitikArticle): number => {
    const titleStr = `${a.title.en} ${a.title.ru} ${a.title.uk}`.toLowerCase();
    const kwStr = a.keywords.join(' ').toLowerCase();
    let score = 0;
    if (a.id === trimmed) score += 100;
    for (const tok of tokens) {
      if (titleStr.includes(tok)) score += 20;
      if (kwStr.includes(tok)) score += 10;
    }
    return score;
  };

  return [...matched].sort((a, b) => scoreArticle(b) - scoreArticle(a));
}
