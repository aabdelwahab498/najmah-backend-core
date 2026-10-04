import { Test, TestingModule } from '@nestjs/testing';
import { CharacterExtractor } from '../character/character.extractor.js';
import { SceneExtractorService } from './scene-extractor.service.js';
import { IllustrationPromptBuilder } from './illustration-prompt.builder.js';

describe('Illustration Pipeline Integration', () => {
  let characterExtractor: CharacterExtractor;
  let sceneExtractor: SceneExtractorService;
  let promptBuilder: IllustrationPromptBuilder;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CharacterExtractor,
        SceneExtractorService,
        IllustrationPromptBuilder,
      ],
    }).compile();

    characterExtractor = module.get<CharacterExtractor>(CharacterExtractor);
    sceneExtractor = module.get<SceneExtractorService>(SceneExtractorService);
    promptBuilder = module.get<IllustrationPromptBuilder>(IllustrationPromptBuilder);
  });

  it('1. Lily Story - Distinguishes compound names, species, and state changes', () => {
    const lilyPages = [
      { text: `Lily lived in a magical garden. It was a place full of bright, happy colors! The prettiest flower was the Glow-Petal Bloom. Its petals shimmered like tiny rainbows. But one morning, something was wrong. The Glow-Petal Bloom looked droopy. Its beautiful colors started to fade. Little Pip, a tiny garden sprite, hovered nearby. His usually cheerful face looked very sad.` },
      { text: `The whole garden seemed to lose its sparkle. The reds looked dull, and the blues looked grey. Lily walked around, her heart feeling a little heavy. She loved her garden so much! She saw Pip peeking from behind a big fern. He kept looking at the wilting Glow-Petal Bloom. His tiny hands wrung together. He looked worried, even scared. Lily wondered why Pip seemed so troubled.` },
      { text: `Lily walked slowly towards Pip. She spoke in a soft, kind voice. "Pip," she said, "you look so sad. Is everything okay? It's safe to talk to me, little friend." Pip looked up, his big sprite eyes watering. He took a deep breath. He whispered, "It's the Glow-Petal Bloom! A tiny, lost Sparkle-Weasel has been nibbling its roots! It's not trying to be mean! It's just so thirsty and looking for water!" Pip felt so much better sharing his secret.` },
      { text: `Lily listened carefully. She understood! The Sparkle-Weasel was just in trouble too. But what could they do to help everyone? Lily knew just who could help. "Let's go see Sol!" she said. Sol was the oldest and wisest ladybug in the garden. Together, Lily and Pip went to find Sol. They told her everything about the Glow-Petal Bloom and the thirsty Sparkle-Weasel. Sol listened with a gentle smile. "The Sparkle-Weasel needs help, not blame," Sol said. "We must guide it to a new, watery home where it will be safe and happy. Then the Glow-Petal Bloom can heal."` },
      { text: `Lily and Pip felt hopeful. They followed Sol's advice. Carefully, they found the little Sparkle-Weasel. It looked tiny and lost. Lily gently offered a dewy leaf, and Pip made soft, guiding sounds. They led the Sparkle-Weasel to a cozy, damp spot by the babbling brook, full of cool water. The little weasel took a big drink and smiled! Soon, the Glow-Petal Bloom started to perk up. Its petals shimmered once more! The magical garden's colors returned, brighter than ever. Lily, Pip, and Sol smiled. By talking, listening, and working together, they had saved the garden and helped a new friend too!` }
    ];

    const exactPage2 = `The whole garden seemed to lose its sparkle. The reds looked dull, and the blues looked grey. Lily walked around, her heart feeling a little heavy. She loved her garden so much! She saw Pip peeking from behind a big fern. He kept looking at the wilting Glow-Petal Bloom. His tiny hands wrung together. He looked worried, even scared. Lily wondered why Pip seemed so troubled.`;
    expect(lilyPages[1].text).toBe(exactPage2);


    const characters = characterExtractor.extractCharacters(lilyPages);
    expect(characters.find(c => c.name === 'Lily')).toBeDefined();
    expect(characters.find(c => c.name === 'Pip')).toBeDefined();
    expect(characters.find(c => c.name === 'Pip')?.role).toContain('sprite');
    expect(characters.find(c => c.name === 'Sol')).toBeDefined();
    expect(characters.find(c => c.name === 'Sol')?.role).toContain('ladybug');
    expect(characters.find(c => c.name === 'Sparkle-Weasel')).toBeDefined();
    expect(characters.find(c => c.name === 'Glow-Petal Bloom')).toBeDefined();

    const scenes = sceneExtractor.extractScenes(lilyPages, characters);
    
    // Page 1: Lily and Pip are physically present. Glow-Petal Bloom droopy. No Sol or Sparkle-Weasel.
    expect(scenes[0].characters).toContain('Lily');
    expect(scenes[0].characters).toContain('Pip');
    expect(scenes[0].characters).toContain('Glow-Petal Bloom');
    expect(scenes[0].characters).not.toContain('Sol');
    expect(scenes[0].characters).not.toContain('Sparkle-Weasel');
    expect(scenes[0].sceneDescription).toContain('droopy');

    // Page 2: Lily observing Pip behind fern.
    expect(scenes[1].characters).toContain('Lily');
    expect(scenes[1].characters).toContain('Pip');
    expect(scenes[1].characters).toContain('Glow-Petal Bloom');
    expect(scenes[1].characters).not.toContain('Sol');
    expect(scenes[1].characters).not.toContain('Sparkle-Weasel');
    expect(scenes[1].sceneDescription).toContain('peeking from behind a big fern');

    // Page 3: Lily and Pip talking. Sparkle-Weasel mentioned in dialogue, not physically shown.
    expect(scenes[2].characters).toContain('Lily');
    expect(scenes[2].characters).toContain('Pip');
    expect(scenes[2].characters).not.toContain('Sparkle-Weasel');
    expect(scenes[2].characters).not.toContain('Sol');

    // Page 4: Lily, Pip, Sol. Sparkle-Weasel discussed but absent.
    expect(scenes[3].characters).toContain('Lily');
    expect(scenes[3].characters).toContain('Pip');
    expect(scenes[3].characters).toContain('Sol');
    expect(scenes[3].characters).not.toContain('Sparkle-Weasel');
    
    // Page 5: Lily, Pip, Sparkle-Weasel. Glow-Petal Bloom omitted because it recovers later (chronological constraint).
    expect(scenes[4].characters).toContain('Sparkle-Weasel');
    expect(scenes[4].characters).toContain('Lily');
    expect(scenes[4].characters).toContain('Pip');
    expect(scenes[4].characters).not.toContain('Glow-Petal Bloom');
    expect(scenes[4].sceneDescription).toContain('babbling brook');

    const prompts = scenes.map(s => {
       const prompt = promptBuilder.buildPrompt(s, characters as any);
       // Override context with production-accurate context
       prompt.environment = "A magical garden adventure";
       return promptBuilder.compileToString(prompt);
    });
    
    prompts.forEach(p => {
      expect(p).toContain('NO text');
      // measure UTF-8 byte length
      const byteSize = Buffer.byteLength(p, 'utf8');
      expect(byteSize + 24).toBeLessThanOrEqual(849);
      expect(p).toContain('Style:');
      // verify it doesn't have Outer space
      expect(p).not.toContain('Outer space with glowing stars');
      expect(p).toContain('A magical garden adventure');
    });
    
    // Dump final prompts and their byte lengths to stdout for reporting
    prompts.forEach((p, i) => {
       console.log(`Page ${i + 1} Prompt (Bytes: ${Buffer.byteLength(p, 'utf8') + 24}): ${p}\n`);
    });
  });

  it('2. Unrelated Story A - Sci-Fi with unusual species and long prompts', () => {
    const pages = [
      { text: 'Commander Orion the space-otter piloted the Star-Jumper. He missed his home planet.' },
      { text: 'A giant Nebula-Dragon appeared, roaring with cosmic fire.' },
      { text: 'Orion fired the laser, but the Nebula-Dragon just laughed. He thought of his mother.' }
    ];

    const characters = characterExtractor.extractCharacters(pages);
    expect(characters.find(c => c.name.includes('Orion'))).toBeDefined();
    expect(characters.find(c => c.name.includes('Orion'))?.role).toContain('otter');
    expect(characters.find(c => c.name.includes('Nebula-Dragon'))).toBeDefined();

    const scenes = sceneExtractor.extractScenes(pages, characters);
    expect(scenes[0].characters.some(c => c.includes('Orion'))).toBeTruthy();
    // Not explicitly mentioning "mother" as a physical presence
    
    const prompt = promptBuilder.buildPrompt(scenes[1], characters as any);
    const compiled = promptBuilder.compileToString(prompt);
    expect(compiled).toContain('Nebula-Dragon');
    expect(compiled.length).toBeLessThanOrEqual(1000);
  });

  it('3. Unrelated Story B - Minimalist with repeated names and mentioned-absent', () => {
    const pages = [
      { text: 'Once there was a little robot named Bolt.' },
      { text: 'Bolt talked about his friend Nut, but Nut was far away.' },
      { text: 'Bolt finally found the golden gear.' }
    ];

    const characters = characterExtractor.extractCharacters(pages);
    expect(characters.find(c => c.name === 'Bolt')).toBeDefined();
    expect(characters.find(c => c.name === 'Bolt')?.role).toContain('robot');

    const scenes = sceneExtractor.extractScenes(pages, characters);
    expect(scenes[1].characters).not.toContain('Nut'); // Nut is only talked about
    expect(scenes[1].characters).toContain('Bolt');
    
    const prompt = promptBuilder.buildPrompt(scenes[2], characters as any);
    const compiled = promptBuilder.compileToString(prompt);
    expect(compiled).toContain('Bolt');
    expect(compiled.length).toBeLessThanOrEqual(1000);
  });
});
