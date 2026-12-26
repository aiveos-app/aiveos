import { useMemo, useState } from 'react'
import {
  Apple,
  Bird,
  BotMessageSquare,
  Brain,
  Bug,
  Cat,
  Cherry,
  Citrus,
  Clover,
  Compass,
  Cpu,
  Crown,
  Dog,
  Eye,
  Feather,
  Fish,
  Flame,
  Flower,
  Flower2,
  Ghost,
  Glasses,
  Leaf,
  Nut,
  Origami,
  Palmtree,
  Panda,
  PawPrint,
  Rabbit,
  Radar,
  Rat,
  RefreshCw,
  Rocket,
  Search,
  Shell,
  Shield,
  Shrimp,
  Skull,
  Smile,
  Snail,
  Sparkles,
  Sprout,
  Squirrel,
  TreePine,
  Trees,
  Turtle,
  Worm,
  Wrench,
  X,
  Zap,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

export interface BotIconPreset {
  id: string
  label: string
  keywords: string
  icon: LucideIcon
  colorClass: string
  badgeClass: string
}

export interface BotEmojiPreset {
  emoji: string
  label: string
  keywords: string
}

export const DEFAULT_BOT_ICON = 'radar'

export const BOT_ICON_PRESETS: BotIconPreset[] = [
  // Robots, heads & personas
  {
    id: 'radar',
    label: '雷达',
    keywords: 'radar 雷达 监控 信号',
    icon: Radar,
    colorClass: 'text-sky-500',
    badgeClass: 'bg-sky-500/15 ring-sky-500/30',
  },
  {
    id: 'bot-chat',
    label: '机器人',
    keywords: 'bot robot 机器人 对话',
    icon: BotMessageSquare,
    colorClass: 'text-blue-500',
    badgeClass: 'bg-blue-500/15 ring-blue-500/30',
  },
  {
    id: 'ghost',
    label: '幽灵',
    keywords: 'ghost 幽灵 精灵 头像',
    icon: Ghost,
    colorClass: 'text-indigo-500',
    badgeClass: 'bg-indigo-500/15 ring-indigo-500/30',
  },
  {
    id: 'smile',
    label: '笑脸',
    keywords: 'smile face 笑脸 头像',
    icon: Smile,
    colorClass: 'text-amber-500',
    badgeClass: 'bg-amber-500/15 ring-amber-500/30',
  },
  {
    id: 'skull',
    label: '骷髅',
    keywords: 'skull 骷髅 头像',
    icon: Skull,
    colorClass: 'text-zinc-400',
    badgeClass: 'bg-zinc-500/15 ring-zinc-500/30',
  },
  {
    id: 'brain',
    label: '大脑',
    keywords: 'brain 大脑 中枢 思考',
    icon: Brain,
    colorClass: 'text-fuchsia-500',
    badgeClass: 'bg-fuchsia-500/15 ring-fuchsia-500/30',
  },
  {
    id: 'glasses',
    label: '学者',
    keywords: 'glasses 眼镜 学者 审查',
    icon: Glasses,
    colorClass: 'text-slate-400',
    badgeClass: 'bg-slate-500/15 ring-slate-500/30',
  },
  {
    id: 'crown',
    label: '皇冠',
    keywords: 'crown 皇冠 总管 领导',
    icon: Crown,
    colorClass: 'text-yellow-500',
    badgeClass: 'bg-yellow-500/15 ring-yellow-500/30',
  },
  {
    id: 'sparkles',
    label: '星芒',
    keywords: 'sparkles ai 星芒 魔法',
    icon: Sparkles,
    colorClass: 'text-violet-500',
    badgeClass: 'bg-violet-500/15 ring-violet-500/30',
  },
  {
    id: 'cpu',
    label: '芯片',
    keywords: 'cpu chip 芯片 核心 机器',
    icon: Cpu,
    colorClass: 'text-cyan-500',
    badgeClass: 'bg-cyan-500/15 ring-cyan-500/30',
  },
  {
    id: 'eye',
    label: '巡检',
    keywords: 'eye 眼睛 巡检 监控',
    icon: Eye,
    colorClass: 'text-indigo-500',
    badgeClass: 'bg-indigo-500/15 ring-indigo-500/30',
  },
  {
    id: 'shield',
    label: '守卫',
    keywords: 'shield 守卫 安全',
    icon: Shield,
    colorClass: 'text-amber-500',
    badgeClass: 'bg-amber-500/15 ring-amber-500/30',
  },
  {
    id: 'rocket',
    label: '火箭',
    keywords: 'rocket 火箭 发布 推进',
    icon: Rocket,
    colorClass: 'text-rose-500',
    badgeClass: 'bg-rose-500/15 ring-rose-500/30',
  },
  {
    id: 'compass',
    label: '指南针',
    keywords: 'compass 指南针 导航',
    icon: Compass,
    colorClass: 'text-emerald-500',
    badgeClass: 'bg-emerald-500/15 ring-emerald-500/30',
  },
  {
    id: 'zap',
    label: '闪电',
    keywords: 'zap 闪电 快速',
    icon: Zap,
    colorClass: 'text-yellow-500',
    badgeClass: 'bg-yellow-500/15 ring-yellow-500/30',
  },
  {
    id: 'flame',
    label: '火焰',
    keywords: 'flame fire 火焰 热情',
    icon: Flame,
    colorClass: 'text-orange-500',
    badgeClass: 'bg-orange-500/15 ring-orange-500/30',
  },
  {
    id: 'wrench',
    label: '排障',
    keywords: 'wrench 扳手 排障 修复',
    icon: Wrench,
    colorClass: 'text-orange-500',
    badgeClass: 'bg-orange-500/15 ring-orange-500/30',
  },

  // Animals & creatures
  {
    id: 'cat',
    label: '猫',
    keywords: 'cat 猫 猫咪 动物',
    icon: Cat,
    colorClass: 'text-amber-500',
    badgeClass: 'bg-amber-500/15 ring-amber-500/30',
  },
  {
    id: 'dog',
    label: '狗',
    keywords: 'dog 狗 小狗 动物',
    icon: Dog,
    colorClass: 'text-orange-500',
    badgeClass: 'bg-orange-500/15 ring-orange-500/30',
  },
  {
    id: 'panda',
    label: '熊猫',
    keywords: 'panda 熊猫 动物',
    icon: Panda,
    colorClass: 'text-emerald-500',
    badgeClass: 'bg-emerald-500/15 ring-emerald-500/30',
  },
  {
    id: 'rabbit',
    label: '兔子',
    keywords: 'rabbit bunny 兔子 动物',
    icon: Rabbit,
    colorClass: 'text-pink-500',
    badgeClass: 'bg-pink-500/15 ring-pink-500/30',
  },
  {
    id: 'bird',
    label: '小鸟',
    keywords: 'bird 鸟 小鸟 动物',
    icon: Bird,
    colorClass: 'text-sky-500',
    badgeClass: 'bg-sky-500/15 ring-sky-500/30',
  },
  {
    id: 'squirrel',
    label: '松鼠',
    keywords: 'squirrel 松鼠 动物',
    icon: Squirrel,
    colorClass: 'text-amber-600',
    badgeClass: 'bg-amber-600/15 ring-amber-600/30',
  },
  {
    id: 'turtle',
    label: '乌龟',
    keywords: 'turtle 乌龟 海龟 动物',
    icon: Turtle,
    colorClass: 'text-teal-500',
    badgeClass: 'bg-teal-500/15 ring-teal-500/30',
  },
  {
    id: 'fish',
    label: '鱼',
    keywords: 'fish 鱼 海洋 动物',
    icon: Fish,
    colorClass: 'text-cyan-500',
    badgeClass: 'bg-cyan-500/15 ring-cyan-500/30',
  },
  {
    id: 'shrimp',
    label: '虾',
    keywords: 'shrimp 虾 海洋 动物',
    icon: Shrimp,
    colorClass: 'text-rose-500',
    badgeClass: 'bg-rose-500/15 ring-rose-500/30',
  },
  {
    id: 'bug',
    label: '甲虫',
    keywords: 'bug 虫 甲虫 昆虫 排障',
    icon: Bug,
    colorClass: 'text-lime-500',
    badgeClass: 'bg-lime-500/15 ring-lime-500/30',
  },
  {
    id: 'snail',
    label: '蜗牛',
    keywords: 'snail 蜗牛 生物',
    icon: Snail,
    colorClass: 'text-emerald-500',
    badgeClass: 'bg-emerald-500/15 ring-emerald-500/30',
  },
  {
    id: 'rat',
    label: '仓鼠',
    keywords: 'rat mouse 老鼠 仓鼠 动物',
    icon: Rat,
    colorClass: 'text-stone-400',
    badgeClass: 'bg-stone-500/15 ring-stone-500/30',
  },
  {
    id: 'worm',
    label: '小虫',
    keywords: 'worm 虫 生物',
    icon: Worm,
    colorClass: 'text-pink-400',
    badgeClass: 'bg-pink-400/15 ring-pink-400/30',
  },
  {
    id: 'paw',
    label: '爪印',
    keywords: 'paw 爪印 宠物 动物',
    icon: PawPrint,
    colorClass: 'text-amber-500',
    badgeClass: 'bg-amber-500/15 ring-amber-500/30',
  },
  {
    id: 'shell',
    label: '贝壳',
    keywords: 'shell 贝壳 海洋',
    icon: Shell,
    colorClass: 'text-cyan-400',
    badgeClass: 'bg-cyan-400/15 ring-cyan-400/30',
  },
  {
    id: 'feather',
    label: '羽毛',
    keywords: 'feather 羽毛 鸟',
    icon: Feather,
    colorClass: 'text-sky-400',
    badgeClass: 'bg-sky-400/15 ring-sky-400/30',
  },
  {
    id: 'origami',
    label: '纸鹤',
    keywords: 'origami 纸鹤 鸟 折纸',
    icon: Origami,
    colorClass: 'text-violet-400',
    badgeClass: 'bg-violet-400/15 ring-violet-400/30',
  },

  // Plants
  {
    id: 'sprout',
    label: '幼苗',
    keywords: 'sprout 幼苗 植物 嫩芽',
    icon: Sprout,
    colorClass: 'text-green-500',
    badgeClass: 'bg-green-500/15 ring-green-500/30',
  },
  {
    id: 'leaf',
    label: '树叶',
    keywords: 'leaf 叶子 树叶 植物',
    icon: Leaf,
    colorClass: 'text-emerald-500',
    badgeClass: 'bg-emerald-500/15 ring-emerald-500/30',
  },
  {
    id: 'clover',
    label: '四叶草',
    keywords: 'clover 四叶草 幸运 植物',
    icon: Clover,
    colorClass: 'text-green-500',
    badgeClass: 'bg-green-500/15 ring-green-500/30',
  },
  {
    id: 'flower',
    label: '花朵',
    keywords: 'flower 花 花朵 植物',
    icon: Flower,
    colorClass: 'text-pink-500',
    badgeClass: 'bg-pink-500/15 ring-pink-500/30',
  },
  {
    id: 'flower2',
    label: '向日葵',
    keywords: 'flower sunflower 花 向日葵 植物',
    icon: Flower2,
    colorClass: 'text-rose-400',
    badgeClass: 'bg-rose-400/15 ring-rose-400/30',
  },
  {
    id: 'tree',
    label: '松树',
    keywords: 'tree pine 松树 植物',
    icon: TreePine,
    colorClass: 'text-emerald-600',
    badgeClass: 'bg-emerald-600/15 ring-emerald-600/30',
  },
  {
    id: 'trees',
    label: '森林',
    keywords: 'trees forest 森林 树木 植物',
    icon: Trees,
    colorClass: 'text-green-600',
    badgeClass: 'bg-green-600/15 ring-green-600/30',
  },
  {
    id: 'palmtree',
    label: '椰树',
    keywords: 'palm 椰树 热带 植物',
    icon: Palmtree,
    colorClass: 'text-teal-500',
    badgeClass: 'bg-teal-500/15 ring-teal-500/30',
  },
  {
    id: 'cherry',
    label: '樱桃',
    keywords: 'cherry 樱桃 水果 植物',
    icon: Cherry,
    colorClass: 'text-rose-500',
    badgeClass: 'bg-rose-500/15 ring-rose-500/30',
  },
  {
    id: 'apple',
    label: '苹果',
    keywords: 'apple 苹果 水果 植物',
    icon: Apple,
    colorClass: 'text-red-500',
    badgeClass: 'bg-red-500/15 ring-red-500/30',
  },
  {
    id: 'citrus',
    label: '柑橘',
    keywords: 'citrus orange lemon 柑橘 橙子 植物',
    icon: Citrus,
    colorClass: 'text-amber-500',
    badgeClass: 'bg-amber-500/15 ring-amber-500/30',
  },
  {
    id: 'nut',
    label: '橡果',
    keywords: 'nut acorn 坚果 橡果 植物',
    icon: Nut,
    colorClass: 'text-amber-700',
    badgeClass: 'bg-amber-700/15 ring-amber-700/30',
  },
]

export const BOT_EMOJI_GROUPS: { id: string; label: string; items: BotEmojiPreset[] }[] = [
  {
    id: 'robots',
    label: '机器人与头像',
    items: [
      { emoji: '🤖', label: '机器人', keywords: 'robot bot 机器人' },
      { emoji: '👾', label: '像素外星', keywords: 'alien pixel 外星 机器人' },
      { emoji: '👽', label: '外星人', keywords: 'alien 外星人 头像' },
      { emoji: '👻', label: '幽灵', keywords: 'ghost 幽灵 精灵' },
      { emoji: '💀', label: '骷髅', keywords: 'skull 骷髅' },
      { emoji: '🎃', label: '南瓜头', keywords: 'pumpkin 南瓜' },
      { emoji: '🧠', label: '大脑', keywords: 'brain 大脑 思考' },
      { emoji: '🧙', label: '法师', keywords: 'wizard mage 法师 巫师' },
      { emoji: '🥷', label: '忍者', keywords: 'ninja 忍者' },
      { emoji: '🕵️', label: '侦探', keywords: 'detective 侦探 排查' },
      { emoji: '🧑‍🚀', label: '宇航员', keywords: 'astronaut 宇航员' },
      { emoji: '🧑‍💻', label: '极客', keywords: 'coder developer 程序员 极客' },
      { emoji: '🦸', label: '超人', keywords: 'hero 英雄' },
      { emoji: '🧚', label: '仙子', keywords: 'fairy 精灵 仙子' },
      { emoji: '🧞', label: '灯神', keywords: 'genie 精灵 灯神' },
      { emoji: '🧜', label: '人鱼', keywords: 'mermaid 人鱼' },
      { emoji: '🧛', label: '吸血鬼', keywords: 'vampire 吸血鬼' },
      { emoji: '🤠', label: '牛仔', keywords: 'cowboy 牛仔' },
      { emoji: '🥸', label: '伪装', keywords: 'disguise 伪装 眼镜' },
      { emoji: '🤓', label: '学霸', keywords: 'nerd 眼镜 学霸' },
      { emoji: '😎', label: '墨镜', keywords: 'cool 墨镜 酷' },
      { emoji: '🧐', label: '审查官', keywords: 'monocle 审查 仔细' },
      { emoji: '😈', label: '小恶魔', keywords: 'devil 恶魔' },
      { emoji: '🤖', label: '铁头', keywords: 'mech 机甲' },
    ].filter((item, idx, arr) => arr.findIndex((x) => x.emoji === item.emoji) === idx),
  },
  {
    id: 'animals',
    label: '动物与生物',
    items: [
      { emoji: '🐱', label: '猫', keywords: 'cat 猫' },
      { emoji: '🐶', label: '狗', keywords: 'dog 狗' },
      { emoji: '🦊', label: '狐狸', keywords: 'fox 狐狸' },
      { emoji: '🐺', label: '狼', keywords: 'wolf 狼' },
      { emoji: '🦝', label: '浣熊', keywords: 'raccoon 浣熊' },
      { emoji: '🐻', label: '熊', keywords: 'bear 熊' },
      { emoji: '🐼', label: '熊猫', keywords: 'panda 熊猫' },
      { emoji: '🐨', label: '考拉', keywords: 'koala 考拉' },
      { emoji: '🐯', label: '老虎', keywords: 'tiger 老虎' },
      { emoji: '🦁', label: '狮子', keywords: 'lion 狮子' },
      { emoji: '🐮', label: '牛', keywords: 'cow 牛' },
      { emoji: '🐷', label: '猪', keywords: 'pig 猪' },
      { emoji: '🐸', label: '青蛙', keywords: 'frog 青蛙' },
      { emoji: '🐵', label: '猴子', keywords: 'monkey 猴子' },
      { emoji: '🐰', label: '兔子', keywords: 'rabbit bunny 兔子' },
      { emoji: '🐹', label: '仓鼠', keywords: 'hamster 仓鼠' },
      { emoji: '🐭', label: '老鼠', keywords: 'mouse 老鼠' },
      { emoji: '🦄', label: '独角兽', keywords: 'unicorn 独角兽' },
      { emoji: '🐴', label: '马', keywords: 'horse 马' },
      { emoji: '🦌', label: '鹿', keywords: 'deer 鹿' },
      { emoji: '🦉', label: '猫头鹰', keywords: 'owl 猫头鹰 夜猫' },
      { emoji: '🦅', label: '老鹰', keywords: 'eagle 鹰' },
      { emoji: '🐧', label: '企鹅', keywords: 'penguin 企鹅 linux' },
      { emoji: '🐦', label: '蓝鸟', keywords: 'bird 鸟' },
      { emoji: '🦆', label: '鸭子', keywords: 'duck 鸭' },
      { emoji: '🦜', label: '鹦鹉', keywords: 'parrot 鹦鹉' },
      { emoji: '🦩', label: '火烈鸟', keywords: 'flamingo 火烈鸟' },
      { emoji: '🦚', label: '孔雀', keywords: 'peacock 孔雀' },
      { emoji: '🦢', label: '天鹅', keywords: 'swan 天鹅' },
      { emoji: '🐝', label: '蜜蜂', keywords: 'bee 蜜蜂 勤劳' },
      { emoji: '🦋', label: '蝴蝶', keywords: 'butterfly 蝴蝶' },
      { emoji: '🐞', label: '瓢虫', keywords: 'ladybug 瓢虫 bug' },
      { emoji: '🐛', label: '毛毛虫', keywords: 'bug caterpillar 虫' },
      { emoji: '🐌', label: '蜗牛', keywords: 'snail 蜗牛' },
      { emoji: '🐢', label: '乌龟', keywords: 'turtle 乌龟' },
      { emoji: '🐍', label: '蛇', keywords: 'snake python 蛇' },
      { emoji: '🦖', label: '霸王龙', keywords: 'dino trex 恐龙' },
      { emoji: '🦕', label: '长颈龙', keywords: 'dino 恐龙' },
      { emoji: '🐉', label: '龙', keywords: 'dragon 龙' },
      { emoji: '🐙', label: '章鱼', keywords: 'octopus 章鱼' },
      { emoji: '🦑', label: '鱿鱼', keywords: 'squid 鱿鱼' },
      { emoji: '🐳', label: '鲸鱼', keywords: 'whale docker 鲸鱼' },
      { emoji: '🐬', label: '海豚', keywords: 'dolphin 海豚' },
      { emoji: '🦈', label: '鲨鱼', keywords: 'shark 鲨鱼' },
      { emoji: '🐠', label: '热带鱼', keywords: 'fish 鱼' },
      { emoji: '🐡', label: '河豚', keywords: 'blowfish 河豚' },
      { emoji: '🦀', label: '螃蟹', keywords: 'crab rust 螃蟹' },
      { emoji: '🦞', label: '龙虾', keywords: 'lobster 龙虾' },
      { emoji: '🦔', label: '刺猬', keywords: 'hedgehog 刺猬' },
      { emoji: '🦦', label: '水獭', keywords: 'otter 水獭' },
      { emoji: '🦥', label: '树懒', keywords: 'sloth 树懒' },
      { emoji: '🦫', label: '海狸', keywords: 'beaver 海狸' },
      { emoji: '🦭', label: '海豹', keywords: 'seal 海豹' },
      { emoji: '🐘', label: '大象', keywords: 'elephant 大象' },
      { emoji: '🦒', label: '长颈鹿', keywords: 'giraffe 长颈鹿' },
      { emoji: '🐿️', label: '松鼠', keywords: 'squirrel 松鼠' },
    ],
  },
  {
    id: 'plants',
    label: '植物与自然',
    items: [
      { emoji: '🌱', label: '幼苗', keywords: 'sprout seedling 幼苗 植物' },
      { emoji: '🌿', label: '绿叶', keywords: 'herb leaf 草 叶子 植物' },
      { emoji: '☘️', label: '三叶草', keywords: 'shamrock 三叶草 植物' },
      { emoji: '🍀', label: '四叶草', keywords: 'clover 四叶草 幸运' },
      { emoji: '🎍', label: '竹子', keywords: 'bamboo 竹子 植物' },
      { emoji: '🍃', label: '风叶', keywords: 'leaf 树叶 植物' },
      { emoji: '🍁', label: '枫叶', keywords: 'maple 枫叶 植物' },
      { emoji: '🍂', label: '落叶', keywords: 'fallen leaf 落叶' },
      { emoji: '🍄', label: '蘑菇', keywords: 'mushroom 蘑菇 真菌' },
      { emoji: '🌵', label: '仙人掌', keywords: 'cactus 仙人掌 多肉' },
      { emoji: '🪴', label: '盆栽', keywords: 'potted plant 盆栽 绿植' },
      { emoji: '🌴', label: '棕榈树', keywords: 'palm 椰树 棕榈' },
      { emoji: '🌳', label: '大树', keywords: 'tree 树' },
      { emoji: '🌲', label: '松树', keywords: 'evergreen pine 松树' },
      { emoji: '🌾', label: '稻穗', keywords: 'rice grain 麦穗 稻' },
      { emoji: '🌷', label: '郁金香', keywords: 'tulip 郁金香 花' },
      { emoji: '🌹', label: '玫瑰', keywords: 'rose 玫瑰 花' },
      { emoji: '🌺', label: '芙蓉', keywords: 'hibiscus 扶桑 芙蓉 花' },
      { emoji: '🌸', label: '樱花', keywords: 'cherry blossom sakura 樱花 花' },
      { emoji: '🌼', label: '雏菊', keywords: 'daisy 雏菊 花' },
      { emoji: '🌻', label: '向日葵', keywords: 'sunflower 向日葵 花' },
      { emoji: '🪷', label: '莲花', keywords: 'lotus 莲花 荷花' },
      { emoji: '🪻', label: '风信子', keywords: 'hyacinth 风信子 花' },
      { emoji: '💐', label: '花束', keywords: 'bouquet 花束' },
      { emoji: '🍎', label: '苹果', keywords: 'apple 苹果' },
      { emoji: '🍊', label: '橘子', keywords: 'orange 橘子' },
      { emoji: '🍋', label: '柠檬', keywords: 'lemon 柠檬' },
      { emoji: '🍒', label: '樱桃', keywords: 'cherry 樱桃' },
      { emoji: '🍑', label: '桃子', keywords: 'peach 桃子' },
      { emoji: '🍓', label: '草莓', keywords: 'strawberry 草莓' },
      { emoji: '🥝', label: '猕猴桃', keywords: 'kiwi 猕猴桃' },
      { emoji: '🥑', label: '牛油果', keywords: 'avocado 牛油果' },
    ],
  },
]

const QUICK_PICKS = ['radar', '🤖', '🦊', '🦉', '🐼', 'cat', '🌱', '🍀', '🐙', 'ghost']

const PRESET_MAP = new Map(BOT_ICON_PRESETS.map((preset) => [preset.id, preset]))
const ALL_RANDOM_ICONS = [
  ...BOT_EMOJI_GROUPS.flatMap((g) => g.items.map((i) => i.emoji)),
  ...BOT_ICON_PRESETS.map((p) => p.id),
]

export function randomBotIcon(exclude?: string): string {
  const pool = exclude ? ALL_RANDOM_ICONS.filter((item) => item !== exclude) : ALL_RANDOM_ICONS
  if (!pool.length) return DEFAULT_BOT_ICON
  return pool[Math.floor(Math.random() * pool.length)]
}

export function isBotChatTab(tab: { kind: string; isBot?: boolean; cwd?: string } | undefined | null): boolean {
  if (tab?.kind !== 'chat') return false
  return Boolean(tab.isBot || /[\\/]bot-workspaces[\\/]/.test(tab.cwd ?? ''))
}

export function botBadgeClass(icon?: string): string {
  const key = icon?.trim() || DEFAULT_BOT_ICON
  const preset = PRESET_MAP.get(key)
  if (preset) return preset.badgeClass
  return 'bg-primary/12 ring-primary/25'
}

export function BotIcon({ icon, className = 'size-4' }: { icon?: string; className?: string }) {
  const key = icon?.trim() || DEFAULT_BOT_ICON
  const preset = PRESET_MAP.get(key)
  if (preset) {
    const Icon = preset.icon
    return <Icon className={`${className} shrink-0 ${preset.colorClass}`} strokeWidth={1.85} />
  }
  return (
    <span
      aria-hidden="true"
      className={`${className} inline-flex shrink-0 items-center justify-center leading-none select-none`}
    >
      {key}
    </span>
  )
}

type PickerTab = 'animals' | 'robots' | 'plants' | 'vector'

const PICKER_TABS: { id: PickerTab; label: string }[] = [
  { id: 'animals', label: '动物' },
  { id: 'robots', label: '机器人/头像' },
  { id: 'plants', label: '植物' },
  { id: 'vector', label: '极简矢量' },
]

export function BotIconPicker({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const [expanded, setExpanded] = useState(false)
  const [tab, setTab] = useState<PickerTab>('animals')
  const [query, setQuery] = useState('')

  const current = value.trim() || DEFAULT_BOT_ICON
  const trimmedQuery = query.trim().toLowerCase()

  const searchResults = useMemo(() => {
    if (!trimmedQuery) return null
    const vectors = BOT_ICON_PRESETS.filter(
      (p) => p.label.toLowerCase().includes(trimmedQuery) || p.keywords.toLowerCase().includes(trimmedQuery),
    ).map((p) => ({ value: p.id, label: p.label }))
    const emojis = BOT_EMOJI_GROUPS.flatMap((g) => g.items)
      .filter((e) => e.label.toLowerCase().includes(trimmedQuery) || e.keywords.toLowerCase().includes(trimmedQuery))
      .map((e) => ({ value: e.emoji, label: e.label }))
    return [...emojis, ...vectors]
  }, [trimmedQuery])

  const activeItems = useMemo(() => {
    if (searchResults) return searchResults
    if (tab === 'vector') return BOT_ICON_PRESETS.map((p) => ({ value: p.id, label: p.label }))
    const group = BOT_EMOJI_GROUPS.find((g) => g.id === tab)
    return (group?.items ?? []).map((e) => ({ value: e.emoji, label: e.label }))
  }, [searchResults, tab])

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-muted-foreground">图标（不受切换 Agent 影响）</span>
        <div className="flex items-center gap-1.5">
          <span className={`flex size-6 items-center justify-center rounded-md ring-1 ${botBadgeClass(current)}`}>
            <BotIcon icon={current} className="size-3.5" />
          </span>
          <button
            type="button"
            title="随机换一个图标"
            aria-label="随机换一个图标"
            onClick={() => onChange(randomBotIcon(current))}
            className="flex size-6 items-center justify-center rounded-md border border-border bg-secondary/40 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <RefreshCw className="size-3" />
          </button>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-[11px] text-foreground transition-colors hover:bg-secondary"
          >
            {expanded ? '收起' : '更多图标…'}
          </button>
        </div>
      </div>

      {/* Compact quick bar */}
      <div className="grid grid-cols-5 gap-1 sm:grid-cols-10">
        {QUICK_PICKS.map((item) => {
          const selected = current === item
          return (
            <button
              key={item}
              type="button"
              onClick={() => onChange(item)}
              className={`flex h-7 items-center justify-center rounded-md border transition-colors ${
                selected ? 'border-primary bg-primary/12' : 'border-border/70 bg-secondary/20 hover:bg-secondary/50'
              }`}
            >
              <BotIcon icon={item} className="size-3.5" />
            </button>
          )
        })}
      </div>

      {/* Expandable rich library drawer */}
      {expanded && (
        <div className="space-y-2 rounded-lg border border-border bg-secondary/20 p-2.5">
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                placeholder="搜索（如：猫、狐狸、植物、机器人）"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="w-full rounded-md border border-border bg-background py-1 pr-6 pl-6.5 text-[11px] outline-none focus:border-primary"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3" />
                </button>
              )}
            </div>
            <input
              type="text"
              maxLength={8}
              placeholder="自定义 Emoji"
              value={
                PRESET_MAP.has(current) || BOT_EMOJI_GROUPS.some((g) => g.items.some((i) => i.emoji === current))
                  ? ''
                  : current
              }
              onChange={(e) => onChange(e.target.value || DEFAULT_BOT_ICON)}
              className="w-24 rounded-md border border-border bg-background px-2 py-1 text-[11px] outline-none focus:border-primary"
            />
          </div>

          {!trimmedQuery && (
            <div className="flex flex-wrap gap-1">
              {PICKER_TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`rounded-md px-2 py-0.5 text-[11px] transition-colors ${
                    tab === t.id
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-background/70 text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          )}

          <div className="grid max-h-44 grid-cols-7 gap-1 overflow-y-auto pr-0.5 sm:grid-cols-9">
            {activeItems.length === 0 ? (
              <div className="col-span-full py-4 text-center text-[11px] text-muted-foreground">
                未找到匹配图标，可直接在右侧输入任意 Emoji
              </div>
            ) : (
              activeItems.map((item) => {
                const selected = current === item.value
                return (
                  <button
                    key={`${item.value}-${item.label}`}
                    type="button"
                    title={item.label}
                    onClick={() => onChange(item.value)}
                    className={`flex h-8 items-center justify-center rounded-md border transition-colors ${
                      selected
                        ? 'border-primary bg-primary/15'
                        : 'border-transparent bg-background/60 hover:border-border hover:bg-background'
                    }`}
                  >
                    <BotIcon icon={item.value} className="size-4 text-[15px]" />
                  </button>
                )
              })
            )}
          </div>
        </div>
      )}
    </div>
  )
}
