/* Aktierna som screenern skannar (Yahoo-symboler, Stockholmsbörsen): Large Cap och Mid Cap
   samt några populära mindre bolag. En symbol som inte finns hos Yahoo hoppas över och
   kontrolleras sedan bara en gång i veckan. Lägg till eller ta bort fritt.
   Ta bort bolag du har insyn i genom jobbet. */
const LIST = [
  // Large Cap
  'ABB.ST', 'ALFA.ST', 'ASSA-B.ST', 'AZN.ST', 'ATCO-A.ST', 'BOL.ST', 'ELUX-B.ST', 'ERIC-B.ST', 'ESSITY-B.ST', 'EVO.ST',
  'GETI-B.ST', 'HEXA-B.ST', 'HM-B.ST', 'INVE-B.ST', 'KINV-B.ST', 'NDA-SE.ST', 'NIBE-B.ST', 'SAAB-B.ST', 'SAND.ST', 'SCA-B.ST',
  'SEB-A.ST', 'SHB-A.ST', 'SKF-B.ST', 'SSAB-B.ST', 'SWED-A.ST', 'TEL2-B.ST', 'TELIA.ST', 'VOLV-B.ST', 'EQT.ST', 'EPI-A.ST',
  'INDU-C.ST', 'LIFCO-B.ST', 'LATO-B.ST', 'ADDT-B.ST', 'AAK.ST', 'AXFO.ST', 'BALD-B.ST', 'BEIJ-B.ST', 'CAST.ST', 'FABG.ST',
  'HUSQ-B.ST', 'HOLM-B.ST', 'INDT.ST', 'LUND-B.ST', 'SECU-B.ST', 'SWEC-B.ST', 'THULE.ST', 'TREL-B.ST', 'VITR.ST', 'WALL-B.ST',
  'WIHL.ST', 'SAVE.ST', 'AZA.ST', 'SOBI.ST', 'EKTA-B.ST', 'MTRS.ST', 'HPOL-B.ST', 'BILL.ST', 'CAMX.ST', 'AFRY.ST',
  'BRAV.ST', 'DOM.ST', 'NOLA-B.ST', 'SAGA-B.ST', 'MCOV-B.ST', 'CLAS-B.ST', 'BETS-B.ST', 'SECT-B.ST', 'ADDV-B.ST', 'MYCR.ST',
  'SINCH.ST', 'VOLCAR-B.ST', 'ALIV-SDB.ST', 'NCC-B.ST', 'PEAB-B.ST', 'SKA-B.ST', 'JM.ST', 'SBB-B.ST', 'BIOA-B.ST', 'LAGR-B.ST',
  // Mid Cap och mindre
  'ACAD.ST', 'ALIF-B.ST', 'ALIG.ST', 'AMBEA.ST', 'ANOD-B.ST', 'ARJO-B.ST', 'ATRLJ-B.ST', 'ATT.ST', 'BEIA-B.ST', 'BERG-B.ST',
  'BETCO.ST', 'BIOG-B.ST', 'BONAV-B.ST', 'BUFAB.ST', 'BURE.ST', 'CATE.ST', 'CIBUS.ST', 'CINT.ST', 'COOR.ST', 'CORE-B.ST',
  'DIOS.ST', 'DUNI.ST', 'ELAN-B.ST', 'ENEA.ST', 'EOLU-B.ST', 'FAG.ST', 'FPAR-A.ST', 'GARO.ST', 'HEBA-B.ST', 'HEM.ST',
  'HMS.ST', 'HTRO.ST', 'HUFV-A.ST', 'IAR-B.ST', 'INSTAL.ST', 'INWI.ST', 'ITAB.ST', 'JOMA.ST', 'KABE-B.ST', 'KAR.ST',
  'KFAST-B.ST', 'KNOW.ST', 'LIAB.ST', 'LOOMIS.ST', 'MEKO.ST', 'MIPS.ST', 'MTG-B.ST', 'MUNTRS.ST', 'NCAB.ST', 'NEWA-B.ST',
  'NIVI-B.ST', 'NOTE.ST', 'NP3.ST', 'NYF.ST', 'OEM-B.ST', 'PDX.ST', 'PLAZ-B.ST', 'PNDX-B.ST', 'PRIC-B.ST', 'PROB.ST',
  'RATO-B.ST', 'RAY-B.ST', 'REJL-B.ST', 'RESURS.ST', 'SCST.ST', 'SDIP-B.ST', 'SINT.ST', 'SKIS-B.ST', 'SLP-B.ST', 'SSAB-A.ST',
  'SVOL-B.ST', 'SYSR.ST', 'TETY.ST', 'TIETOS.ST', 'TOBII.ST', 'TROAX.ST', 'VBG-B.ST', 'VIT-B.ST', 'VNV.ST', 'XVIVO.ST',
  'BHG.ST', 'BOOZT.ST', 'EMBRAC-B.ST', 'HANZA.ST', 'KAMBI.ST', 'MILDEF.ST', 'NOBA.ST', 'PACT.ST', 'RVRC.ST', 'STOR-B.ST',
  'YUBICO.ST', 'AQ.ST', 'BEIJ-B.ST', 'BRIN-B.ST', 'CTT.ST', 'EPRO-B.ST', 'FNOX.ST', 'GRNG.ST', 'HOFI.ST', 'IPCO.ST',
  'LIME.ST', 'MEDCAP.ST', 'NETI-B.ST', 'NOBI.ST', 'OX2.ST', 'PEXA-B.ST', 'QLINEA.ST', 'SAAB-B.ST', 'SEZI.ST', 'SOLT.ST',
  'STEF-B.ST', 'SUS.ST', 'TRAC-B.ST', 'TRUE-B.ST', 'VERI.ST', 'VPLAY-B.ST', 'WBGR-B.ST', 'XANO-B.ST', 'ZZ-B.ST', 'ACTI.ST',
  'AXIS.ST', 'BMAX.ST', 'BOUL.ST', 'CRED-A.ST', 'ENRO.ST', 'FG.ST', 'GENO.ST', 'HNSA.ST', 'IVSO.ST', 'K2A-B.ST',
  'LUMI.ST', 'MAHA-A.ST', 'NELLY.ST', 'NMAN.ST', 'OP.ST', 'ORES.ST', 'PRFO.ST', 'READ.ST', 'SAS.ST', 'SFAB.ST'
,
  // Small Cap (används främst i lägena Balanserad och Aktiv; likviditetskravet sållar bort de minst handlade)
  'ARP.ST', 'BALCO.ST', 'BRG-B.ST', 'CLAS-B.ST', 'DUST.ST', 'ELON.ST', 'ENZY.ST', 'FMM-B.ST', 'GIGSEK.ST', 'HEXI.ST',
  'IMMNOV.ST', 'INTEG-B.ST', 'KDEV.ST', 'LINC.ST', 'MAG.ST', 'MOMENT.ST', 'NCC-A.ST', 'NETEL.ST', 'NIL-B.ST', 'NOKIA-SEK.ST',
  'OASM.ST', 'ONCO.ST', 'PREV-B.ST', 'RAIL.ST', 'RECI-B.ST', 'REZT.ST', 'SAGA-D.ST', 'SBOK.ST', 'SEMC.ST', 'SENS.ST',
  'SIVE.ST', 'SKF-A.ST', 'SPEC.ST', 'STAR-B.ST', 'SVED-B.ST', 'TEQ.ST', 'TFBANK.ST', 'TRIAN-B.ST', 'VICO.ST', 'VSSAB-B.ST',
  'WISE.ST', 'XBRANE.ST', 'ACAST.ST', 'ALLIGO-B.ST', 'ANNE-B.ST', 'BICO.ST', 'BTS-B.ST', 'CANTA.ST', 'CAT-B.ST', 'CRNO-B.ST',
  'EG7.ST', 'ELTEL.ST', 'EPEN.ST', 'FLAT-B.ST', 'G5EN.ST', 'GREEN.ST', 'HPOL-B.ST', 'ISOFOL.ST', 'KAR.ST', 'KNOW.ST',
  'LAMM-B.ST', 'MSON-B.ST', 'NAXS.ST', 'NOBI.ST', 'NWG.ST', 'OPTI.ST', 'ORT-B.ST', 'PIERCE.ST', 'PLEJD.ST', 'PRIC-B.ST',
  'QLIRO.ST', 'RUGB.ST', 'SDS.ST', 'SLEEP.ST', 'SOF-B.ST', 'STWK.ST', 'SYNACT.ST', 'TOBII.ST', 'TRANS.ST', 'VOLO.ST'
];
export const UNIVERSE = [...new Set(LIST)];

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
