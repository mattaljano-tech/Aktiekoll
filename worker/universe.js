/* Aktierna som screenern skannar under dagen (Yahoo-symboler, Stockholmsbörsen).
   Lägg till eller ta bort fritt. En symbol som inte finns hos Yahoo hoppas bara över.
   Ta bort bolag du har insyn i genom jobbet. */
export const UNIVERSE = [
  // OMXS30 och andra stora bolag
  'ABB.ST', 'ALFA.ST', 'ASSA-B.ST', 'AZN.ST', 'ATCO-A.ST', 'BOL.ST', 'ELUX-B.ST', 'ERIC-B.ST', 'ESSITY-B.ST', 'EVO.ST',
  'GETI-B.ST', 'HEXA-B.ST', 'HM-B.ST', 'INVE-B.ST', 'KINV-B.ST', 'NDA-SE.ST', 'NIBE-B.ST', 'SAAB-B.ST', 'SAND.ST', 'SCA-B.ST',
  'SEB-A.ST', 'SHB-A.ST', 'SKF-B.ST', 'SSAB-B.ST', 'SWED-A.ST', 'TEL2-B.ST', 'TELIA.ST', 'VOLV-B.ST', 'EQT.ST', 'EPI-A.ST',
  'INDU-C.ST', 'LIFCO-B.ST', 'LATO-B.ST', 'ADDT-B.ST', 'AAK.ST', 'AXFO.ST', 'BALD-B.ST', 'BEIJ-B.ST', 'CAST.ST', 'FABG.ST',
  'HUSQ-B.ST', 'HOLM-B.ST', 'INDT.ST', 'LUND-B.ST', 'SECU-B.ST', 'SWEC-B.ST', 'THULE.ST', 'TREL-B.ST', 'VITR.ST', 'WALL-B.ST',
  'WIHL.ST', 'SAVE.ST', 'AZA.ST', 'SOBI.ST', 'EKTA-B.ST', 'MTRS.ST', 'HPOL-B.ST', 'BILL.ST', 'CAMX.ST', 'AFRY.ST',
  'BRAV.ST', 'DOM.ST', 'NOLA-B.ST', 'SAGA-B.ST', 'MCOV-B.ST', 'CLAS-B.ST', 'BETS-B.ST', 'SECT-B.ST', 'ADDV-B.ST', 'MYCR.ST',
  'SINCH.ST', 'VOLCAR-B.ST', 'ALIV-SDB.ST', 'NCC-B.ST', 'PEAB-B.ST', 'SKA-B.ST', 'JM.ST', 'SBB-B.ST', 'BIOA-B.ST', 'LAGR-B.ST'
];

/* Världsmarknaden: index, valutor och råvaror som visas i fliken Idag */
export const MARKETS = [
  { symbol: '^OMX', name: 'OMXS30', group: 'Sverige' },
  { symbol: '^OMXSPI', name: 'Stockholm All-Share', group: 'Sverige' },
  { symbol: '^GDAXI', name: 'DAX (Tyskland)', group: 'Europa' },
  { symbol: '^STOXX50E', name: 'Euro Stoxx 50', group: 'Europa' },
  { symbol: '^GSPC', name: 'S&P 500 (USA)', group: 'USA' },
  { symbol: '^IXIC', name: 'Nasdaq (USA)', group: 'USA' },
  { symbol: '^N225', name: 'Nikkei (Japan)', group: 'Asien' },
  { symbol: '^HSI', name: 'Hang Seng (Hongkong)', group: 'Asien' },
  { symbol: 'USDSEK=X', name: 'Dollar i kronor', group: 'Valuta' },
  { symbol: 'EURSEK=X', name: 'Euro i kronor', group: 'Valuta' },
  { symbol: 'BZ=F', name: 'Olja (Brent)', group: 'Råvaror' },
  { symbol: 'GC=F', name: 'Guld', group: 'Råvaror' }
];

/* Nyhetssökningar för marknaden som helhet (Google Nyheter, svenska) */
export const NEWS_QUERIES = ['Stockholmsbörsen', 'börsen idag aktier', 'världsmarknaden börs', 'fonder sparande'];
