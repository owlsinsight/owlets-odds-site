// Team colours, for the cards of a LOOK (src/looks.js): a game's card runs from one team's colour
// to the other's. The colours are few and all dark enough for white text; their values are in
// public/looks/teams.css. A team that is not listed gets one of four quiet greys: never a colour
// that is not its own. To add a team, put its name, as the odds feed writes it, under its colour.

const TEAMS = {
  red: `Atlanta Hawks|Chicago Bulls|Houston Rockets|Miami Heat|Portland Trail Blazers|Toronto Raptors|Los Angeles Clippers
    |Calgary Flames|Carolina Hurricanes|Chicago Blackhawks|Detroit Red Wings|New Jersey Devils|Washington Capitals|Florida Panthers
    |Arizona Diamondbacks|Boston Red Sox|Cincinnati Reds|Los Angeles Angels|Philadelphia Phillies|St. Louis Cardinals|Washington Nationals
    |Arizona Cardinals|Kansas City Chiefs|San Francisco 49ers|Tampa Bay Buccaneers|Atlanta Falcons
    |Liverpool|Manchester United|Arsenal|Nottingham Forest|Brentford|Sunderland|Bournemouth|Southampton|Middlesbrough|Sheffield United|Bristol City|Charlton Athletic|Barnsley|Wrexham|Lincoln City|Rotherham United|Leyton Orient|Swindon Town
    |Bayern Munich|Stuttgart|RB Leipzig|Bayer Leverkusen|FC Koln|Mainz|Union Berlin|Freiburg|Fortuna Dusseldorf|Sevilla|Athletic Bilbao|Atletico Madrid|Osasuna|Rayo Vallecano|Girona|Granada|Almeria
    |AC Milan|Monza|Cremonese|Lille|Rennes|Monaco|Brest|Nimes|Benfica|Braga|PSV Eindhoven|Feyenoord|Ajax|Twente|FC Twente|Utrecht|Slavia Prague|Olympiacos|Aberdeen|Red Star Belgrade|Spartak Moscow|Standard Liege|Antwerp|Royal Antwerp|Red Bull Salzburg|New York Red Bulls|Toronto FC|Atlanta United|Lens|Le Mans|AZ Alkmaar|NEC Nijmegen|Stoke City|Galatasaray|Sparta Rotterdam|Hapoel Beer Sheva`,
  maroon: `Cleveland Cavaliers|Colorado Avalanche|Washington Commanders|Aston Villa|West Ham United|Burnley|Roma|Torino|Barcelona|Metz|Hearts|Motherwell|Bradford City|Colorado Rapids|Genoa|Salernitana`,
  orange: `Phoenix Suns|New York Knicks|Anaheim Ducks|Edmonton Oilers|Philadelphia Flyers|New York Islanders|Baltimore Orioles|Houston Astros|San Francisco Giants|New York Mets|Detroit Tigers|Cincinnati Bengals|Cleveland Browns|Denver Broncos|Chicago Bears
    |Hull City|Blackpool|Luton Town|Valencia|Lorient|Shakhtar Donetsk|Dundee United|Houston Dynamo|FC Cincinnati|Istanbul Basaksehir|Volendam`,
  gold: `Los Angeles Lakers|Indiana Pacers|Utah Jazz|Boston Bruins|Pittsburgh Penguins|Vegas Golden Knights|Nashville Predators|Pittsburgh Pirates|San Diego Padres|Milwaukee Brewers|Pittsburgh Steelers|New Orleans Saints|Green Bay Packers
    |Borussia Dortmund|Wolverhampton|Wolverhampton Wanderers|Villarreal|Cadiz|Las Palmas|Watford|Cambridge United|Mansfield Town|Nantes|AEK Athens|Fenerbahce|NAC Breda|Bodo/Glimt|Livingston|Columbus Crew|Nashville SC|Norwich City|Oxford United|Estoril|Parma|Lecce|Verona|Hellas Verona|Newport County`,
  green: `Boston Celtics|Milwaukee Bucks|Dallas Stars|Minnesota Wild|Athletics|Oakland Athletics|New York Jets|Philadelphia Eagles|Seattle Kraken
    |Werder Bremen|Wolfsburg|Monchengladbach|Real Betis|Elche|Racing Santander|Sassuolo|Venezia|Saint-Etienne|Sporting CP|Celtic|Hibernian|Plymouth Argyle|Yeovil Town|Ferencvaros|Panathinaikos|Rapid Vienna|Omonia Nicosia|Portland Timbers|Austin FC|FC Groningen|Groningen|Rio Ave|Moreirense`,
  teal: `Charlotte Hornets|San Jose Sharks|Seattle Mariners|Miami Marlins|Miami Dolphins|Jacksonville Jaguars`,
  sky: `Memphis Grizzlies|Utah Mammoth|Tennessee Titans|Detroit Lions|Carolina Panthers|Tampa Bay Rays|Manchester City|Coventry City|Lazio|Napoli|Celta Vigo|Malaga|Marseille|Le Havre|Slovan Bratislava|Zenit St Petersburg|New York City FC|Sporting Kansas City|Minnesota United|Oklahoma City Thunder`,
  blue: `Dallas Mavericks|Orlando Magic|Buffalo Sabres|St. Louis Blues|Tampa Bay Lightning|Toronto Maple Leafs|Vancouver Canucks|New York Rangers|Montreal Canadiens
    |Chicago Cubs|Kansas City Royals|Los Angeles Dodgers|Texas Rangers|Toronto Blue Jays|Buffalo Bills|Indianapolis Colts|Los Angeles Rams|Los Angeles Chargers|New York Giants|Detroit Pistons|Golden State Warriors|Philadelphia 76ers
    |Chelsea|Everton|Leicester City|Brighton|Ipswich Town|Birmingham City|Cardiff City|Reading|Portsmouth|Queens Park Rangers|Sheffield Wednesday|Wigan Athletic|Huddersfield Town|Blackburn Rovers|Stockport County|Peterborough United|Shrewsbury Town|Chesterfield|Bristol Rovers|Gillingham|Crystal Palace
    |Hoffenheim|Schalke 04|Schalke|Hamburger SV|Hertha Berlin|Bochum|Darmstadt|Magdeburg|Karlsruher|Holstein Kiel|Paderborn|Inter Milan|Atalanta|Como|Brescia|Empoli|Sampdoria|Lyon|Strasbourg|Troyes|Auxerre|Paris FC|Real Sociedad|Alaves|Espanyol|Getafe|Levante|Deportivo La Coruna|Real Oviedo|Leganes
    |Porto|Famalicao|Rangers|Kilmarnock|St Johnstone|Genk|Gent|Club Brugge|Heerenveen|PEC Zwolle|FC Copenhagen|Dynamo Kyiv|Dinamo Zagreb|Lech Poznan|Los Angeles Galaxy|LA Galaxy|San Jose Earthquakes|CF Montreal|Seattle Sounders|Frosinone`,
  navy: `Denver Nuggets|Minnesota Timberwolves|Washington Wizards|Columbus Blue Jackets|Winnipeg Jets|Atlanta Braves|Cleveland Guardians|Minnesota Twins|New York Yankees|Dallas Cowboys|Houston Texans|New England Patriots|Seattle Seahawks
    |Tottenham Hotspur|Millwall|Preston North End|Southend United|Paris Saint-Germain|Bologna|Cagliari|Bordeaux|Falkirk|Dundee|Anderlecht|Viking|Philadelphia Union|New England Revolution|Vancouver Whitecaps|New Orleans Pelicans|West Bromwich Albion`,
  purple: `Sacramento Kings|Colorado Rockies|Baltimore Ravens|Minnesota Vikings|Fiorentina|Toulouse|Real Valladolid|Orlando City|Austria Vienna`,
  black: `Brooklyn Nets|Los Angeles Kings|Ottawa Senators|Chicago White Sox|Las Vegas Raiders|Juventus|Udinese|Newcastle United|Fulham|Eintracht Frankfurt|Angers|Nice|Besiktas|Sturm Graz|LASK Linz|Notts County|Derby County|Port Vale|St Mirren|Partizan Belgrade|DC United|Los Angeles FC|Inter Miami`,
  silver: `San Antonio Spurs|Real Madrid|Leeds United|Swansea City|Augsburg|Bolton Wanderers|Tranmere Rovers`,
};

const COLOUR = new Map(Object.entries(TEAMS).flatMap(([colour, names]) => names.split('|').map((name) => [name.trim(), colour])));
export const COLOURS = Object.keys(TEAMS);
export const QUIET = ['slate', 'stone', 'moss', 'plum'];

const quiet = (name) => QUIET[[...name].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) >>> 0, 7) % QUIET.length];
const colour = (name) => COLOUR.get(name) ?? quiet(name);

// The two classes of a game's card, "a-red b-navy": the first side's colour, then the second's.
// Two teams of one colour: the second is drawn in black, or in silver when both are black.
export function colours(first, second) {
  const [a, b] = [colour(first), colour(second)];
  return `a-${a} b-${a !== b ? b : a === 'black' ? 'silver' : 'black'}`;
}
