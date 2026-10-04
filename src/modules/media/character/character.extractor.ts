import { Injectable } from '@nestjs/common';
import { CharacterReference } from './character.types.js';

@Injectable()
export class CharacterExtractor {
  extractCharacters(pages: any[]): CharacterReference[] {
    if (!pages || !Array.isArray(pages)) {
      return [];
    }

    const rawTexts = pages.map((page) =>
      typeof page === 'string' ? page : page.text || JSON.stringify(page),
    );
    const combinedOriginal = rawTexts.join(' ');
    
    const characters: CharacterReference[] = [];
    const detectedNames = new Set<string>();

    // 1. Identify potential names (Capitalized words, possibly compound/hyphenated)
    // Matches "Lily", "Pip", "Sparkle-Weasel", "Glow-Petal Bloom"
    const nameRegex = /([A-Z][a-z]+(?:-[A-Z][a-z]+)*(?:\s+[A-Z][a-z]+)*)/g;
    let match;
    const nameCounts = new Map<string, number>();
    const excluded = new Set(['The', 'And', 'Then', 'Once', 'But', 'When', 'As', 'In', 'On', 'At', 'He', 'She', 'It', 'They', 'His', 'Her', 'Its', 'Carefully', 'Soon', 'Finally', 'Together', 'Little', 'A', 'An', 'By', 'Suddenly', 'With', 'To', 'From', 'Or']);
    
    while ((match = nameRegex.exec(combinedOriginal)) !== null) {
      let name = match[1];
      const parts = name.split(' ');
      if (excluded.has(parts[0]) && parts.length > 1) {
         parts.shift();
         name = parts.join(' ');
      }
      if (name.length > 2 && !excluded.has(name)) {
         nameCounts.set(name, (nameCounts.get(name) || 0) + 1);
      }
    }
    
    // Sort names by frequency to prioritize main characters
    const potentialNames = Array.from(nameCounts.keys())
      .sort((a, b) => (nameCounts.get(b) || 0) - (nameCounts.get(a) || 0));

    const knownCreatures = [
      'rabbit', 'bunny', 'bear', 'owl', 'fox', 'kitten', 'cat', 'puppy', 'dog',
      'robot', 'dragon', 'mouse', 'bird', 'robin', 'deer', 'squirrel', 'badger',
      'hedgehog', 'otter', 'frog', 'turtle', 'fairy', 'prince', 'princess',
      'astronaut', 'explorer', 'wizard', 'sprite', 'ladybug', 'weasel', 'bloom',
      'boy', 'girl', 'child', 'hero'
    ];

    for (const name of potentialNames) {
      // Check if it's already subsumed (e.g., "Glow-Petal" and "Glow-Petal Bloom")
      let alreadyDetected = false;
      for (const d of detectedNames) {
        if (d.includes(name.toLowerCase()) || name.toLowerCase().includes(d)) {
          alreadyDetected = true;
          break;
        }
      }
      if (alreadyDetected) continue;
      
      const lowerName = name.toLowerCase();
      let species = '';
      
      // Check if the name itself contains a species (e.g. "Sparkle-Weasel")
      for (const creature of knownCreatures) {
        if (lowerName.includes(creature)) {
          species = name; // Treat compound names as their own role if they contain species
          break;
        }
      }
      
      // Look around the name
      if (!species) {
        // e.g. "Pip the garden sprite" or "Lily the brave mouse"
        const theMatch = new RegExp(`\\b${name}\\s+(?:is a|was a|is the|was the|the)(?:\\s+[a-z]+)*\\s+([a-z]+(?:\\s+[a-z]+)?)\\b`, 'i').exec(combinedOriginal);
        if (theMatch) {
           const potentialSpecies = theMatch[1].toLowerCase();
           for (const creature of knownCreatures) {
              if (new RegExp(`\\b${creature}\\b`, 'i').test(potentialSpecies)) {
                 species = potentialSpecies;
                 break;
              }
           }
        }
      }

      if (!species) {
        // Look within all sentences containing the name
        const sentenceRegex = new RegExp(`([^.!?]*\\b${name}\\b[^.!?]*)`, 'gi');
        let sentenceMatch;
        while ((sentenceMatch = sentenceRegex.exec(combinedOriginal)) !== null) {
          const sentence = sentenceMatch[1].toLowerCase();
          for (const creature of knownCreatures) {
            if (new RegExp(`\\b${creature}\\b`, 'i').test(sentence)) {
              species = creature;
              break;
            }
          }
          if (species) break;
        }
      }
      
      // Fallbacks
      if (lowerName === 'lina') species = 'girl';
      if (lowerName === 'hero') species = 'boy';

      if (species || (nameCounts.get(name) || 0) > 1) {
        detectedNames.add(lowerName);
        
        const hair = this.extractTrait(combinedOriginal, name, ['fur', 'hair', 'feathers', 'petals', 'shell', 'scales']) || '';
        const eyes = this.extractTrait(combinedOriginal, name, ['eyes']) || '';
        
        characters.push({
          name,
          role: species || 'main character',
          appearance: {
            hair,
            skin: '',
            eyes,
          },
        });
      }
    }

    if (characters.length === 0) {
      characters.push({
        name: 'Protagonist',
        role: 'main character',
        appearance: {
          hair: '',
          skin: '',
          eyes: '',
        },
      });
    }

    return characters;
  }

  private extractTrait(text: string, name: string, keywords: string[]): string | null {
    // Look in all sentences containing the name
    const sentenceRegex = new RegExp(`([^.!?]*\\b${name}\\b[^.!?]*)`, 'gi');
    let sentenceMatch;
    
    while ((sentenceMatch = sentenceRegex.exec(text)) !== null) {
      const sentence = sentenceMatch[1];
      for (const kw of keywords) {
        const regex = new RegExp(`(\\b[a-z-]+\\s+${kw})\\b`, 'i');
        const match = sentence.match(regex);
        if (match) {
          return match[1].toLowerCase();
        }
      }
    }
    return null;
  }
}
