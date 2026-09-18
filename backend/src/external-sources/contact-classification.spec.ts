import {
  classifyEmailAddress,
  classifyPhoneByNearbyText,
} from './contact-classification';

describe('contact-classification', () => {
  describe('classifyEmailAddress', () => {
    it('klassificerar en allmän BRF-adress som GENERAL', () => {
      expect(classifyEmailAddress('styrelsen@brf-vaderkvarnen.se')).toEqual({
        category: 'GENERAL',
      });
      expect(classifyEmailAddress('info@brfexempel.se')).toEqual({
        category: 'GENERAL',
      });
    });

    it('klassificerar en rollbaserad adress som ROLE med rätt roll', () => {
      expect(classifyEmailAddress('ordforande@brfexempel.se')).toEqual({
        category: 'ROLE',
        role: 'ORDFORANDE',
      });
      expect(classifyEmailAddress('kassor@brfexempel.se')).toEqual({
        category: 'ROLE',
        role: 'KASSOR',
      });
    });

    it('prioriterar vice ordförande före ordförande', () => {
      expect(classifyEmailAddress('vice.ordforande@brfexempel.se')).toEqual({
        category: 'ROLE',
        role: 'VICE_ORDFORANDE',
      });
    });

    it('klassificerar en persons egen adress som UNCLASSIFIED - gissar aldrig PERSON av lokaldelen ensam', () => {
      expect(classifyEmailAddress('anna.andersson@brfexempel.se')).toEqual({
        category: 'UNCLASSIFIED',
      });
    });
  });

  describe('classifyPhoneByNearbyText', () => {
    it('klassificerar ett telefonnummer med en rollrubrik i närheten som ROLE', () => {
      expect(classifyPhoneByNearbyText('Ordförande: 070-123 45 67')).toEqual({
        category: 'ROLE',
        role: 'ORDFORANDE',
      });
    });

    it('klassificerar ett telefonnummer utan rollrubrik som GENERAL', () => {
      expect(
        classifyPhoneByNearbyText('Ring oss på telefon 08-123 45 67'),
      ).toEqual({
        category: 'GENERAL',
      });
    });

    it('klassificerar text utan roll- eller allmänsignal som UNCLASSIFIED', () => {
      expect(classifyPhoneByNearbyText('Anna Andersson 070-123 45 67')).toEqual(
        {
          category: 'UNCLASSIFIED',
        },
      );
    });
  });
});
