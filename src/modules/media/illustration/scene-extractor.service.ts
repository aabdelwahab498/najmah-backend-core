import { Injectable } from '@nestjs/common';
import { Scene } from './types/illustration.types.js';

@Injectable()
export class SceneExtractorService {
  /**
   * Deterministically extracts scenes from the raw story pages.
   * Future implementation: Use an LLM to enrich the scene descriptions if needed.
   * For now, it deterministically parses the text.
   *
   * @param pages The JSON array of story pages
   * @returns An array of Scenes mapped to their respective page numbers
   */
  extractScenes(pages: any[], knownCharacters?: any[]): Scene[] {
    if (!pages || !Array.isArray(pages)) {
      return [];
    }

    // Extract names from known characters (CharacterBible[] or string[] or CharacterReference[])
    const knownNames: string[] = (knownCharacters || []).map((c: any) => {
      if (typeof c === 'string') return c;
      return c.characterName || c.name || '';
    }).filter((n) => n.length > 0);

    return pages.map((page, index) => {
      const text =
        typeof page === 'string' ? page : page.text || JSON.stringify(page);

      const environment = this.inferEnvironment(text);

      // Determine which characters actually appear on this page
      const lower = text.toLowerCase();
      let pageCharacters: string[] = [];

      if (knownNames.length > 0) {
        pageCharacters = knownNames.filter((name) => {
          const nameRegex = new RegExp(`\\b${name.toLowerCase()}\\b`, 'i');
          if (!nameRegex.test(lower)) return false;
          
          // Exclude if only mentioned in a memory, thought, or dialogue
          const memoryRegex = new RegExp(`(?:remembered|missed|thought of|wondered about|imagined|wished for|spoke of|talked about|told.{0,30}about).{0,60}?\\b${name.toLowerCase()}\\b`, 'i');
          const isSpokenOf = new RegExp(`\\b${name.toLowerCase()}\\b.{0,40}(?:needs help|is in trouble|was just in trouble)`, 'i').test(lower);
          
          const matchCount = (lower.match(new RegExp(`\\b${name.toLowerCase()}\\b`, 'ig')) || []).length;
          
          let allInQuotes = matchCount > 0;
          let dialogueMatches = 0;
          let m;
          const nameRegexGlobal = new RegExp(`\\b${name.toLowerCase()}\\b`, 'ig');
          while ((m = nameRegexGlobal.exec(lower)) !== null) {
              const quotesBefore = (lower.substring(0, m.index).match(/"/g) || []).length;
              if (quotesBefore % 2 === 0) {
                  allInQuotes = false;
              } else {
                  dialogueMatches++;
              }
          }

          if (memoryRegex.test(lower) || isSpokenOf || allInQuotes) {
             const memoryMatches = (lower.match(new RegExp(`(?:remembered|missed|thought of|wondered about|imagined|wished for|spoke of|talked about|told.{0,30}about).{0,60}?\\b${name.toLowerCase()}\\b`, 'ig')) || []).length;
             const spokenOfMatches = (lower.match(new RegExp(`\\b${name.toLowerCase()}\\b.{0,40}(?:needs help|is in trouble|was just in trouble)`, 'ig')) || []).length;
             
             if (matchCount === 1) {
                 if (allInQuotes || memoryMatches > 0 || spokenOfMatches > 0) return false;
             } else {
                 if (memoryMatches + spokenOfMatches + dialogueMatches >= matchCount) {
                     return false;
                 }
             }
          }
          // Explicit absence check even without memory verbs
          if (new RegExp(`\\b${name.toLowerCase()}\\b.{0,20}(?:was far away|wasn't there|is absent|was gone)`).test(lower)) {
             return false;
          }
          
          return true;
        });

        // If no named character was explicitly mentioned on this page,
        // associate the first primary character rather than inventing characters
        if (pageCharacters.length === 0 && knownNames.length > 0) {
          pageCharacters = [knownNames[0]];
        }
      }

      if (pageCharacters.length === 0) {
        pageCharacters = ['Main Character'];
      }

      // Clean visual moment for prompt clarity - preserves object states and chronology of this exact page
      // Extract full sentences until we hit a reasonable limit, prioritizing physical action over dialogue
      let cleanDescription = '';
      // Strip all dialogue completely to isolate physical actions, including leftover dialogue tags
      let noDialogueText = text.replace(/"[^"]*"/g, '.');
      noDialogueText = noDialogueText.replace(/\b(he|she|they|it) (said|whispered|asked|spoke|replied)[^.]*\./gi, '.');
      noDialogueText = noDialogueText.replace(/\b(said|whispered|asked|spoke|replied) (he|she|they|it)[^.]*\./gi, '.');
      noDialogueText = noDialogueText.replace(/\s+/g, ' ').trim();
      const sentences = noDialogueText.match(/[^.!?]+[.!?]+/g) || [noDialogueText];
      
      let sentencesToUse = sentences.filter((s: string) => s.trim().length > 10);
      if (sentencesToUse.length === 0) sentencesToUse = sentences;

      // Filter out narrative filler by keeping only sentences that mention characters non-possessively,
      // or that contain key pronouns/object state keywords to preserve required visual context.
      let actionSentences = sentencesToUse.filter((s: string) => {
        // Exclude sentences that explicitly mention a character not present in this scene
        const mentionsAbsentCharacter = knownNames.some(name => {
          if (pageCharacters.includes(name)) return false;
          return new RegExp(`\\b${name.toLowerCase()}\\b`, 'i').test(s);
        });
        if (mentionsAbsentCharacter) return false;

        const hasChar = pageCharacters.some(charName => {
          const regex = new RegExp(`\\b${charName.toLowerCase()}(?!'s\\b)\\b`, 'i');
          return regex.test(s);
        });
        const hasPronounOrState = /\b(he|she|his|her|its|they|their|reds|blues)\b/i.test(s);
        return hasChar || hasPronounOrState;
      });
      
      if (actionSentences.length === 0) actionSentences = sentencesToUse;

      for (const s of actionSentences) {
        if ((cleanDescription + s).length < 304) {
          cleanDescription += s.trim() + ' ';
        } else {
          break;
        }
      }
      
      if (!cleanDescription) {
        cleanDescription = actionSentences[0] || text.substring(0, 304);
      }
      
      cleanDescription = cleanDescription.replace(/\s+/g, ' ').trim();
      
      // Filter characters to only those actually present in the chosen visual moment
      // Exclude possessive-only mentions (e.g. "Sol's advice" doesn't mean Sol is there)
      let finalCharacters = pageCharacters.filter(charName => {
        const lowerName = charName.toLowerCase();
        // Check if the name appears non-possessively
        const regex = new RegExp(`\\b${lowerName}(?!'s\\b)\\b`, 'i');
        return regex.test(cleanDescription);
      });
      
      if (finalCharacters.length === 0) {
         finalCharacters = pageCharacters.length > 0 ? [pageCharacters[0]] : ['Main Character'];
      }

      // Infer emotion from the cleaned visual action to prevent backstory keywords from corrupting the mood
      const emotion = this.inferEmotion(cleanDescription);

      return {
        pageNumber: index + 1,
        sceneDescription: cleanDescription,
        characters: finalCharacters,
        environment,
        emotion,
      };
    });
  }

  private inferEmotion(text: string): string {
    const lower = text.toLowerCase();
    // Prioritize negative/concerned states over backstory happy keywords
    if (
      lower.includes('sad') ||
      lower.includes('droop') ||
      lower.includes('fade') ||
      lower.includes('wilt') ||
      lower.includes('worri') ||
      lower.includes('anxious') ||
      lower.includes('troubled')
    )
      return 'Concern and mystery';
    if (
      lower.includes('happy') ||
      lower.includes('smile') ||
      lower.includes('joy') ||
      lower.includes('laugh') ||
      lower.includes('cheer')
    )
      return 'Joyful and uplifting';
    if (
      lower.includes('cry') ||
      lower.includes('tears') ||
      lower.includes('lost')
    )
      return 'Melancholy but hopeful';
    if (
      lower.includes('scared') ||
      lower.includes('dark') ||
      lower.includes('fear') ||
      lower.includes('shadow')
    )
      return 'Mysterious and slightly tense';
    if (
      lower.includes('wonder') ||
      lower.includes('magic') ||
      lower.includes('glow') ||
      lower.includes('sparkle')
    )
      return 'Magical wonder and awe';
    if (
      lower.includes('brave') ||
      lower.includes('climb') ||
      lower.includes('run') ||
      lower.includes('fly')
    )
      return 'Courageous and adventurous';
    return 'Calm and engaging';
  }

  private inferEnvironment(text: string): string {
    const lower = text.toLowerCase();
    if (
      lower.includes('forest') ||
      lower.includes('tree') ||
      lower.includes('woods') ||
      lower.includes('leaves')
    )
      return 'A lush, magical forest';
    if (
      lower.includes('space') ||
      lower.includes('star') ||
      lower.includes('planet') ||
      lower.includes('moon')
    )
      return 'Outer space with glowing stars';
    if (
      lower.includes('ocean') ||
      lower.includes('sea') ||
      lower.includes('water') ||
      lower.includes('wave')
    )
      return 'Underwater kingdom';
    if (
      lower.includes('castle') ||
      lower.includes('palace') ||
      lower.includes('tower') ||
      lower.includes('throne')
    )
      return 'A grand storybook castle';
    if (
      lower.includes('meadow') ||
      lower.includes('flower') ||
      lower.includes('garden') ||
      lower.includes('field')
    )
      return 'A sunlit blooming meadow';
    if (
      lower.includes('room') ||
      lower.includes('bed') ||
      lower.includes('house') ||
      lower.includes('cottage')
    )
      return 'A cozy storybook cottage';
    return 'A cozy, imaginative environment';
  }
}
