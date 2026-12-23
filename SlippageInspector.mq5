//+------------------------------------------------------------------+
//|                                            SlippageInspector.mq5 |
//|                                  Per-EA slippage inspector (MT5) |
//+------------------------------------------------------------------+
//  Full-chart panel. The left side lists every expert found in the
//  account history (click to select), the right side lists whole
//  trades: one row per position with the entry and exit execution
//  prices and the combined slippage of both legs.
//
//  Reference price ("REF") per leg, in this order:
//     ORD  - the pending order's own price          (exact)
//     SL   - the stop-loss level that was hit       (exact)
//     TP   - the take-profit level that was hit     (exact)
//     TICK - last quote before the order hit the server (estimate)
//     BAR  - M1 bar open when no tick is available  (rough estimate)
//
//  Experts are grouped by their detected EA name, not by magic number: several
//  magics used by the same EA are shown once with all magics and trades merged.
//  The optional dashboard sync sends whole-trade slippage and detected magics ->
//  EA names to the MT5 dashboard, which shows slippage in its trade history and
//  uses the names to replace placeholder "EA #<magic>" labels.
//+------------------------------------------------------------------+
#property copyright "Slippage Inspector"
#property version   "2.15"
#property description "Whole-trade slippage inspector: full-chart panel, expert list on the left,"
#property description "one row per trade with the combined entry+exit execution slippage,"
#property description "merged by EA name and optionally shared with the MT5 dashboard."

//--- inputs
input group "History"
input int  InpLookbackDays    = 0;       // Lookback days (0 = full account history)
input int  InpMaxTickAgeDays  = 120;     // Do not reconstruct ticks older than (days)
input bool InpShowManual      = true;    // Include trades with no magic number
input bool InpUseBarFallback  = true;    // Fall back to M1 bar when ticks are missing

//--- dashboard sharing
input group "Dashboard sync"
input bool   InpSyncDashboard   = true;  // Share slippage and EA names with dashboard
input string InpSlippageSyncUrl = "https://multi-mt5-dashboard-production.up.railway.app/api/slippage/sync"; // Slippage sync URL
input int    InpSyncIntervalSec = 15;    // Upload interval (seconds)

//--- layout
#define PFX         "SLP_"
#define TOP_H       56
#define HEAD_H      84
#define TH_H        26
#define ROW_H       30
#define FOOT_H      40
#define EA_H        56
#define CHART_H     128
#define MAX_ROWS    32
#define MAX_EAS     24
#define MAX_BARS    64

//--- columns (fractions of the content width)
#define NCOL        13
#define C_OPENED    0
#define C_SYMBOL    1
#define C_DIR       2
#define C_LOTS      3
#define C_REFIN     4
#define C_FILLIN    5
#define C_REFOUT    6
#define C_FILLOUT   7
#define C_PTS       8
#define C_COST      9
#define C_PNL       10
#define C_SRC       11
#define C_STATUS    12

double g_frac[NCOL] =
{
   0.0000, 0.1310, 0.2162, 0.2598, 0.3100, 0.3952, 0.4803,
   0.5655, 0.6507, 0.7183, 0.7991, 0.8886, 1.0000
};

//--- palette
const color CLR_BG        = C'18,21,29';
const color CLR_BAR       = C'27,31,42';
const color CLR_SIDE      = C'15,18,25';
const color CLR_CHART     = C'20,23,31';
const color CLR_GRID      = C'36,41,52';
const color CLR_BORDER    = C'44,50,63';
const color CLR_ROW_A     = C'24,28,37';
const color CLR_ROW_B     = C'21,25,33';
const color CLR_ROW_SEL   = C'30,36,51';
const color CLR_HOVER     = C'34,40,54';
const color CLR_TEXT      = C'214,218,226';
const color CLR_DIM       = C'128,136,152';
const color CLR_MUT       = C'88,96,112';
const color CLR_GREEN     = C'46,189,133';
const color CLR_RED       = C'235,87,87';
const color CLR_AMBER     = C'240,173,78';
const color CLR_BLUE      = C'76,141,255';
const color CLR_BUY       = C'94,160,255';
const color CLR_SELL      = C'255,159,90';

//--- reference price sources
#define SRC_NONE  0
#define SRC_ORD   1
#define SRC_SL    2
#define SRC_TP    3
#define SRC_TICK  4
#define SRC_BAR   5

//+------------------------------------------------------------------+
//| Data                                                             |
//+------------------------------------------------------------------+
struct DealRec
{
   long     ticket;
   long     order;
   long     pos_id;
   long     magic;
   string   sym;
   datetime dt;
   long     msc;
   int      dtype;
   int      entry;
   int      reason;
   double   vol;
   double   price;
   int      otype;
   double   oprice;
   long     osetup;
   double   sl;
   double   tp;
   int      gid;
   bool     calc;
   int      src;
   double   ref;
   double   pts;
   double   cost;
   double   net;
   string   cc;
};

struct TradeRec
{
   long     pos_id;
   int      gid;
   string   sym;
   int      dir;
   long     open_msc;
   long     close_msc;
   datetime open_dt;
   datetime close_dt;
   double   in_vol;
   double   out_vol;
   double   in_fill;
   double   in_ref;
   double   out_fill;
   double   out_ref;
   bool     in_ref_ok;
   bool     out_ref_ok;
   int      legs_in;
   int      legs_out;
   double   pts;
   double   cost;
   double   pnl;
   int      src_mask;
   bool     calc;
   bool     ok;
   bool     open;
};

struct EaGroup
{
   string key;
   string magic_label;
   long   magic;
   string magics;
   string comment;
   int    count;
};

DealRec  g_deals[];
TradeRec g_trades[];
EaGroup  g_groups[];

int      g_td[];        // deal indices, grouped by trade
int      g_tstart[];    // first deal index per trade
int      g_tcount[];    // deals per trade
int      g_order[];     // trade indices sorted by last activity

int      g_view[];      // trade indices for the selected expert, newest first
int      g_calc[];      // trade indices waiting for reference computation

int      g_sel       = -1;
string   g_sel_key   = "";
int      g_page      = 0;
int      g_pages     = 1;
int      g_ea_page   = 0;

bool     g_dirty     = false;
bool     g_retry     = false;
string   g_hover     = "";
int      g_chart_acc = 0;

//--- layout (recomputed on every chart resize)
int      g_W = 1200;
int      g_H = 800;
int      g_side = 300;
int      g_cx = 322;
int      g_cw = 856;
int      g_chy = 140;
int      g_thy = 268;
int      g_y0 = 294;
int      g_rows = 20;
int      g_ea_y0 = 108;
int      g_ea_vis = 12;
int      g_col[NCOL];

string   g_ccy = "USD";
string   g_money = "$";

//--- dashboard sync state (persists across history rescans)
string   g_synced_keys[];
datetime g_last_dash_sync = 0;
string   g_dash_status    = "Dashboard: waiting";

//+------------------------------------------------------------------+
//| Small helpers                                                    |
//+------------------------------------------------------------------+
bool InRect(const int x, const int y, const int rx, const int ry, const int rw, const int rh)
{
   return(x >= rx && x < rx + rw && y >= ry && y < ry + rh);
}

string FmtDT(const datetime t)
{
   MqlDateTime s;
   TimeToStruct(t, s);
   return StringFormat("%02d.%02d.%02d %02d:%02d:%02d",
                       s.day, s.mon, s.year % 100, s.hour, s.min, s.sec);
}

string FmtSigned(const double v, const int dg, const bool money)
{
   double eps = (dg >= 2) ? 0.005 : 0.05;
   if(MathAbs(v) < eps)
      return money ? g_money + "0.00" : "0.0";
   string sign = (v > 0) ? "+" : "-";
   string body = DoubleToString(MathAbs(v), dg);
   if(money) body = g_money + body;
   return sign + body;
}

color SlipColor(const double v, const int dg)
{
   double eps = (dg >= 2) ? 0.005 : 0.05;
   if(v > eps)  return CLR_GREEN;
   if(v < -eps) return CLR_RED;
   return CLR_MUT;
}

string SrcName(const int src)
{
   switch(src)
   {
      case SRC_ORD:  return "ORD";
      case SRC_SL:   return "SL";
      case SRC_TP:   return "TP";
      case SRC_TICK: return "TICK";
      case SRC_BAR:  return "BAR";
   }
   return "n/a";
}

int SrcBit(const int src)
{
   if(src <= 0 || src > 5) return 0;
   return(1 << src);
}

string CleanEaLabel(const string raw)
{
   string s = raw;
   StringReplace(s, "\t", " ");
   StringReplace(s, "\r", " ");
   StringReplace(s, "\n", " ");
   StringTrimLeft(s);
   StringTrimRight(s);
   while(StringFind(s, "  ") >= 0)
      StringReplace(s, "  ", " ");
   return s;
}

bool InstanceSeparator(const ushort ch)
{
   return(ch == 32 || ch == 46 || ch == 95 || ch == 35 || ch == 45 || ch == 58); // space . _ # - :
}

void TrimInstanceSeparators(string &s)
{
   StringTrimRight(s);
   while(StringLen(s) > 0)
   {
      int last = StringLen(s) - 1;
      if(!InstanceSeparator(StringGetCharacter(s, last))) break;
      s = StringSubstr(s, 0, last);
      StringTrimRight(s);
   }
}

bool IsInstanceToken(const string token)
{
   int n = StringLen(token);
   if(n < 1 || n > 24) return false;
   string low = token;
   StringToLower(low);
   bool hasDigit = false;
   for(int i = 0; i < n; i++)
   {
      ushort ch = StringGetCharacter(low, i);
      if(ch >= 48 && ch <= 57) { hasDigit = true; continue; }
      if((ch >= 97 && ch <= 122) || ch == 32 || ch == 46 || ch == 45 || ch == 95 || ch == 35) continue;
      return false;
   }
   return hasDigit;
}

// Candidate base after removing one trailing instance-style token that contains a
// digit: "Foo L1", "Foo S26", "Foo (Run 2)", "Foo_v3", "Foo2". This is only a
// candidate. MergeAutoInstanceGroups() acts on it only when multiple names agree.
string InstanceBaseName(const string raw)
{
   string s = CleanEaLabel(raw);
   int n = StringLen(s);
   if(n < 4) return s;
   string low = s;
   StringToLower(low);

   ushort last = StringGetCharacter(low, n - 1);
   if(last == 41 || last == 93) // ')' or ']'
   {
      ushort opening = (last == 41) ? 40 : 91;
      int op = n - 2;
      while(op >= 0 && StringGetCharacter(low, op) != opening) op--;
      if(op > 0)
      {
         string token = StringSubstr(s, op + 1, n - op - 2);
         if(IsInstanceToken(token))
         {
            string base = StringSubstr(s, 0, op);
            TrimInstanceSeparators(base);
            if(StringLen(base) >= 2) return base;
         }
      }
      return s;
   }

   int p = n - 1;
   bool hasDigit = false;
   while(p >= 0)
   {
      ushort ch = StringGetCharacter(low, p);
      if((ch >= 97 && ch <= 122) || (ch >= 48 && ch <= 57) || ch == 46 || ch == 35)
      {
         if(ch >= 48 && ch <= 57) hasDigit = true;
         p--;
      }
      else break;
   }
   if(!hasDigit) return s;

   int q = p;
   while(q >= 0 && InstanceSeparator(StringGetCharacter(low, q))) q--;
   if(q < p)
   {
      string base = StringSubstr(s, 0, q + 1);
      TrimInstanceSeparators(base);
      if(StringLen(base) >= 2) return base;
      return s;
   }

   // Directly attached numeric suffix only: "MyEA2" -> candidate "MyEA".
   q = n - 1;
   bool attachedDigits = false;
   while(q >= 0)
   {
      ushort ch = StringGetCharacter(low, q);
      if((ch >= 48 && ch <= 57) || ch == 46)
      {
         if(ch >= 48 && ch <= 57) attachedDigits = true;
         q--;
      }
      else break;
   }
   if(attachedDigits)
   {
      string base = StringSubstr(s, 0, q + 1);
      TrimInstanceSeparators(base);
      if(StringLen(base) >= 2) return base;
   }
   return s;
}

// Position of the second word-separating space, or -1 for one/two-word names.
int FamilyPrefixPos(const string name)
{
   int n = StringLen(name), spaces = 0;
   for(int i = 0; i < n; i++)
      if(StringGetCharacter(name, i) == 32)
      {
         spaces++;
         if(spaces == 2) return i;
      }
   return -1;
}

string FamilyPrefix2(const string name)
{
   int p = FamilyPrefixPos(name);
   return(p < 0) ? name : StringSubstr(name, 0, p);
}

string CleanComment(const string raw)
{
   string s = raw;
   StringTrimLeft(s);
   StringTrimRight(s);
   if(s == "") return "";

   string l = s;
   StringToLower(l);

   if(StringFind(l, "from #") == 0) return "";
   if(StringFind(l, "c#") == 0)     return "";
   if(StringFind(l, "[sl") == 0)    return "";
   if(StringFind(l, "[tp") == 0)    return "";
   if(StringFind(l, "sl ") == 0)    return "";
   if(StringFind(l, "tp ") == 0)    return "";
   if(StringFind(l, "so ") == 0)    return "";
   if(StringFind(l, "so:") == 0)    return "";

   return CleanEaLabel(s);
}

//+------------------------------------------------------------------+
//| Groups                                                           |
//+------------------------------------------------------------------+
void ResetGroups()
{
   ArrayResize(g_groups, 0);
   ArrayResize(g_calc, 0);
   ArrayResize(g_view, 0);
}

string NameKey(const string cc)
{
   string s = cc;
   StringToLower(s);
   return "E:" + s;
}

void UpdateGroupMagicLabel(const int gi)
{
   if(gi < 0 || gi >= ArraySize(g_groups)) return;
   string raw = g_groups[gi].magics;
   if(raw == "")
   {
      g_groups[gi].magic_label = "";
      return;
   }

   string parts[];
   int n = StringSplit(raw, StringGetCharacter(",", 0), parts);
   long vals[];
   ArrayResize(vals, n);
   int m = 0;
   for(int i = 0; i < n; i++)
   {
      long v = (long)StringToInteger(parts[i]);
      if(v != 0) vals[m++] = v;
   }
   ArrayResize(vals, m);
   for(int i = 1; i < m; i++)
   {
      long cur = vals[i];
      int j = i - 1;
      while(j >= 0 && vals[j] > cur)
      {
         vals[j + 1] = vals[j];
         j--;
      }
      vals[j + 1] = cur;
   }

   string csv = "", label = "";
   for(int i = 0; i < m; i++)
   {
      if(i > 0)
      {
         csv += ",";
         label += ", ";
      }
      csv += IntegerToString(vals[i]);
      label += "#" + IntegerToString(vals[i]);
   }
   g_groups[gi].magics = csv;
   g_groups[gi].magic_label = label;
}

bool GroupHasMagic(const int gi, const long magic)
{
   if(gi < 0 || gi >= ArraySize(g_groups) || magic == 0) return false;
   string needle = "," + IntegerToString(magic) + ",";
   return(StringFind("," + g_groups[gi].magics + ",", needle) >= 0);
}

int FindGroupByMagic(const long magic)
{
   if(magic == 0) return -1;
   for(int i = 0; i < ArraySize(g_groups); i++)
      if(GroupHasMagic(i, magic)) return i;
   return -1;
}

int FindGroupByName(const string cc)
{
   if(cc == "") return -1;
   string key = NameKey(cc);
   for(int i = 0; i < ArraySize(g_groups); i++)
      if(g_groups[i].key == key) return i;
   return -1;
}

void AddMagicToGroup(const int gi, const long magic)
{
   if(gi < 0 || gi >= ArraySize(g_groups) || magic == 0 || GroupHasMagic(gi, magic)) return;
   if(g_groups[gi].magics == "") g_groups[gi].magics = IntegerToString(magic);
   else g_groups[gi].magics += "," + IntegerToString(magic);
   if(g_groups[gi].magic == 0) g_groups[gi].magic = magic;
   UpdateGroupMagicLabel(gi);
}

void RemoveGroupAt(const int idx)
{
   int n = ArraySize(g_groups);
   if(idx < 0 || idx >= n) return;
   for(int i = idx; i < n - 1; i++)
   {
      g_groups[i].key         = g_groups[i + 1].key;
      g_groups[i].magic_label = g_groups[i + 1].magic_label;
      g_groups[i].magic       = g_groups[i + 1].magic;
      g_groups[i].magics      = g_groups[i + 1].magics;
      g_groups[i].comment     = g_groups[i + 1].comment;
      g_groups[i].count       = g_groups[i + 1].count;
   }
   ArrayResize(g_groups, n - 1);
}

// Moves every magic of "absorbed" into "keep" and removes the now-empty duplicate.
int MergeGroups(const int keep, const int absorbed)
{
   if(keep == absorbed || keep < 0 || absorbed < 0 ||
      keep >= ArraySize(g_groups) || absorbed >= ArraySize(g_groups)) return keep;
   string raw = g_groups[absorbed].magics;
   if(raw != "")
   {
      string parts[];
      int n = StringSplit(raw, StringGetCharacter(",", 0), parts);
      for(int i = 0; i < n; i++)
      {
         long magic = (long)StringToInteger(parts[i]);
         if(magic != 0) AddMagicToGroup(keep, magic);
      }
   }
   g_groups[keep].count += g_groups[absorbed].count;
   RemoveGroupAt(absorbed);
   return((absorbed < keep) ? keep - 1 : keep);
}

int EnsureNamedGroup(const int gi, const string cc)
{
   if(gi < 0 || cc == "") return gi;
   if(g_groups[gi].comment != "") return gi;

   int named = FindGroupByName(cc);
   if(named >= 0 && named != gi) return MergeGroups(named, gi);

   g_groups[gi].comment = cc;
   g_groups[gi].key     = NameKey(cc);
   return gi;
}

// One sidebar group per detected EA name. Every magic number seen for that EA is
// attached to the same group; unnamed magics remain in their own "Magic #..." group.
int FindOrAddGroup(const long magic, const string cc)
{
   if(magic != 0)
   {
      int byMagic = FindGroupByMagic(magic);
      if(byMagic >= 0) return EnsureNamedGroup(byMagic, cc);
   }

   if(cc != "")
   {
      int named = FindGroupByName(cc);
      if(named >= 0)
      {
         AddMagicToGroup(named, magic);
         return named;
      }
   }
   else if(magic == 0)
   {
      for(int i = 0; i < ArraySize(g_groups); i++)
         if(g_groups[i].key == "M0") return i;
   }

   int n = ArraySize(g_groups);
   ArrayResize(g_groups, n + 1);
   g_groups[n].key         = (cc != "") ? NameKey(cc) : ((magic != 0) ? "M" + IntegerToString(magic) : "M0");
   g_groups[n].magic       = magic;
   g_groups[n].magics      = "";
   g_groups[n].comment     = cc;
   g_groups[n].magic_label = "";
   g_groups[n].count       = 0;
   AddMagicToGroup(n, magic);
   return n;
}

// Adaptive auto-merge: compare every detected name's candidate base. A suffix is
// removed only when at least two distinct raw names belong to that same base
// (or the exact base name exists alongside a suffixed variant). A single name is
// never shortened, so e.g. a future "GEDIYA M30" with no sibling stays intact.
void MergeAutoInstanceGroups()
{
   string targets[];
   ArrayResize(targets, 0);

   for(int i = 0; i < ArraySize(g_groups); i++)
   {
      if(g_groups[i].comment == "") continue;
      string base = InstanceBaseName(g_groups[i].comment);
      string baseKey = NameKey(base);
      bool listed = false;
      for(int k = 0; k < ArraySize(targets); k++)
         if(targets[k] == baseKey) { listed = true; break; }
      if(listed) continue;

      int rawCount = 0;
      bool hasVariant = false;
      for(int j = 0; j < ArraySize(g_groups); j++)
      {
         if(g_groups[j].comment == "") continue;
         string cj = InstanceBaseName(g_groups[j].comment);
         if(NameKey(cj) != baseKey) continue;
         rawCount++;
         if(NameKey(g_groups[j].comment) != baseKey) hasVariant = true;
      }
      if(rawCount >= 2 && hasVariant)
      {
         int t = ArraySize(targets);
         ArrayResize(targets, t + 1);
         targets[t] = baseKey;
      }
   }

   for(int t = 0; t < ArraySize(targets); t++)
   {
      string wanted = targets[t];
      int keep = -1;
      string canonical = "";

      // Prefer an already-unadorned name ("Legacy") as the display spelling.
      for(int i = 0; i < ArraySize(g_groups); i++)
      {
         if(g_groups[i].comment != "" && NameKey(g_groups[i].comment) == wanted)
         {
            keep = i;
            canonical = g_groups[i].comment;
            break;
         }
      }
      if(keep < 0)
      {
         for(int i = 0; i < ArraySize(g_groups); i++)
         {
            if(g_groups[i].comment == "") continue;
            string candidate = InstanceBaseName(g_groups[i].comment);
            if(NameKey(candidate) == wanted)
            {
               keep = i;
               canonical = candidate;
               break;
            }
         }
      }
      if(keep < 0) continue;

      g_groups[keep].comment = canonical;
      g_groups[keep].key = NameKey(canonical);

      // Merge every other suffix variant into the chosen group, removing its duplicate.
      for(int j = ArraySize(g_groups) - 1; j >= 0; j--)
      {
         if(j == keep || g_groups[j].comment == "") continue;
         string candidate = InstanceBaseName(g_groups[j].comment);
         if(NameKey(candidate) != wanted) continue;
         keep = MergeGroups(keep, j);
      }
   }

   // Second adaptive layer: one EA can also have descriptive variants that share a
   // multi-word family prefix, e.g. "Kong BTC Daily Breakout Sell", "Kong BTC M15
   // Breakout Buy". Group names with the same first two words when at least one has
   // additional words. Exact two-word names anchor the display spelling; a lone
   // multi-word name is never shortened.
   string ftargets[];
   ArrayResize(ftargets, 0);
   for(int i = 0; i < ArraySize(g_groups); i++)
   {
      if(g_groups[i].comment == "") continue;
      string prefix = FamilyPrefix2(g_groups[i].comment);
      string prefixKey = NameKey(prefix);
      bool listed = false;
      for(int k = 0; k < ArraySize(ftargets); k++)
         if(ftargets[k] == prefixKey) { listed = true; break; }
      if(listed) continue;

      int members = 0;
      bool hasVariant = false;
      for(int j = 0; j < ArraySize(g_groups); j++)
      {
         if(g_groups[j].comment == "") continue;
         if(NameKey(FamilyPrefix2(g_groups[j].comment)) != prefixKey) continue;
         members++;
         if(FamilyPrefixPos(g_groups[j].comment) >= 0) hasVariant = true;
      }
      if(members >= 2 && hasVariant)
      {
         int t = ArraySize(ftargets);
         ArrayResize(ftargets, t + 1);
         ftargets[t] = prefixKey;
      }
   }

   for(int t = 0; t < ArraySize(ftargets); t++)
   {
      string wanted = ftargets[t];
      int keep = -1;
      string canonical = "";

      for(int i = 0; i < ArraySize(g_groups); i++)
      {
         if(g_groups[i].comment != "" && FamilyPrefixPos(g_groups[i].comment) < 0 &&
            NameKey(g_groups[i].comment) == wanted)
         {
            keep = i;
            canonical = g_groups[i].comment;
            break;
         }
      }
      if(keep < 0)
      {
         for(int i = 0; i < ArraySize(g_groups); i++)
         {
            if(g_groups[i].comment == "") continue;
            string candidate = FamilyPrefix2(g_groups[i].comment);
            if(NameKey(candidate) == wanted)
            {
               keep = i;
               canonical = candidate;
               break;
            }
         }
      }
      if(keep < 0) continue;

      g_groups[keep].comment = canonical;
      g_groups[keep].key = NameKey(canonical);

      for(int j = ArraySize(g_groups) - 1; j >= 0; j--)
      {
         if(j == keep || g_groups[j].comment == "") continue;
         string candidate = FamilyPrefix2(g_groups[j].comment);
         if(NameKey(candidate) != wanted) continue;
         keep = MergeGroups(keep, j);
      }
   }
}

bool GroupLess(const int a, const int b)
{
   if(g_groups[a].count != g_groups[b].count)
      return(g_groups[a].count > g_groups[b].count);
   return(StringCompare(g_groups[a].key, g_groups[b].key) < 0);
}

int g_remap[];

void SortGroups()
{
   int n = ArraySize(g_groups);
   ArrayResize(g_remap, n);
   if(n < 2)
   {
      if(n == 1) g_remap[0] = 0;
      return;
   }

   int order[];
   ArrayResize(order, n);
   for(int i = 0; i < n; i++) order[i] = i;

   for(int i = 1; i < n; i++)
   {
      int cur = order[i];
      int j   = i - 1;
      while(j >= 0 && GroupLess(cur, order[j]))
      {
         order[j + 1] = order[j];
         j--;
      }
      order[j + 1] = cur;
   }

   for(int i = 0; i < n; i++) g_remap[order[i]] = i;

   EaGroup ng[];
   ArrayResize(ng, n);
   for(int i = 0; i < n; i++)
   {
      int s = order[i];
      ng[i].key         = g_groups[s].key;
      ng[i].magic_label = g_groups[s].magic_label;
      ng[i].magic       = g_groups[s].magic;
      ng[i].magics      = g_groups[s].magics;
      ng[i].comment     = g_groups[s].comment;
      ng[i].count       = g_groups[s].count;
   }
   for(int i = 0; i < n; i++)
   {
      g_groups[i].key         = ng[i].key;
      g_groups[i].magic_label = ng[i].magic_label;
      g_groups[i].magic       = ng[i].magic;
      g_groups[i].magics      = ng[i].magics;
      g_groups[i].comment     = ng[i].comment;
      g_groups[i].count       = ng[i].count;
   }
}

void ApplyRemap()
{
   for(int i = 0; i < ArraySize(g_deals); i++)
      if(g_deals[i].gid >= 0 && g_deals[i].gid < ArraySize(g_remap))
         g_deals[i].gid = g_remap[g_deals[i].gid];

   for(int i = 0; i < ArraySize(g_trades); i++)
      if(g_trades[i].gid >= 0 && g_trades[i].gid < ArraySize(g_remap))
         g_trades[i].gid = g_remap[g_trades[i].gid];
}

void AddLiveGroups()
{
   int i, n;

   n = PositionsTotal();
   for(i = 0; i < n; i++)
   {
      ulong t = PositionGetTicket(i);
      if(t == 0) continue;
      long magic = PositionGetInteger(POSITION_MAGIC);
      if(magic == 0) continue;
      string cc = CleanComment(PositionGetString(POSITION_COMMENT));
      FindOrAddGroup(magic, cc);
   }

   n = OrdersTotal();
   for(i = 0; i < n; i++)
   {
      ulong t = OrderGetTicket(i);
      if(t == 0) continue;
      long magic = OrderGetInteger(ORDER_MAGIC);
      if(magic == 0) continue;
      string cc = CleanComment(OrderGetString(ORDER_COMMENT));
      FindOrAddGroup(magic, cc);
   }
}

void ResolveSelection()
{
   g_sel = -1;
   if(g_sel_key != "")
      for(int i = 0; i < ArraySize(g_groups); i++)
         if(g_groups[i].key == g_sel_key)
         {
            g_sel = i;
            break;
         }

   if(g_sel < 0 && ArraySize(g_groups) > 0)
   {
      g_sel     = 0;
      g_sel_key = g_groups[0].key;
   }
   if(ArraySize(g_groups) == 0)
   {
      g_sel     = -1;
      g_sel_key = "";
   }
}

string GroupName(const int i, const int maxlen = 26)
{
   string s = g_groups[i].comment;
   if(g_groups[i].magic != 0)
   {
      if(s == "") s = "Magic " + g_groups[i].magic_label;
   }
   else if(s == "")
      s = "Manual / no magic";

   if(StringLen(s) > maxlen) s = StringSubstr(s, 0, maxlen) + "...";
   return s;
}

string GroupSub(const int i)
{
   string m = g_groups[i].magic_label;
   string c = IntegerToString(g_groups[i].count) + " trades";
   return(m == "") ? c : m + "  |  " + c;
}

//+------------------------------------------------------------------+
//| Deal copy / sort                                                 |
//+------------------------------------------------------------------+
void CopyDeal(const DealRec &s, DealRec &d)
{
   d.ticket  = s.ticket;
   d.order   = s.order;
   d.pos_id  = s.pos_id;
   d.magic   = s.magic;
   d.sym     = s.sym;
   d.dt      = s.dt;
   d.msc     = s.msc;
   d.dtype   = s.dtype;
   d.entry   = s.entry;
   d.reason  = s.reason;
   d.vol     = s.vol;
   d.price   = s.price;
   d.otype   = s.otype;
   d.oprice  = s.oprice;
   d.osetup  = s.osetup;
   d.sl      = s.sl;
   d.tp      = s.tp;
   d.gid     = s.gid;
   d.calc    = s.calc;
   d.src     = s.src;
   d.ref     = s.ref;
   d.pts     = s.pts;
   d.cost    = s.cost;
   d.net     = s.net;
   d.cc      = s.cc;
}

bool DealLess(const DealRec &a, const DealRec &b)
{
   if(a.pos_id != b.pos_id) return(a.pos_id < b.pos_id);
   if(a.msc != b.msc)       return(a.msc < b.msc);
   return(a.ticket < b.ticket);
}

void SortDealsByPos(DealRec &src[], DealRec &dst[])
{
   int n = ArraySize(src);
   ArrayResize(dst, n);
   if(n == 0) return;

   int ord[];
   ArrayResize(ord, n);
   for(int i = 0; i < n; i++) ord[i] = i;

   int gaps[] = {701, 301, 132, 57, 23, 10, 4, 1};
   int ng = ArraySize(gaps);

   for(int g = 0; g < ng; g++)
   {
      int gap = gaps[g];
      for(int i = gap; i < n; i++)
      {
         int cur = ord[i];
         int j = i;
         while(j >= gap && DealLess(src[cur], src[ord[j - gap]]))
         {
            ord[j] = ord[j - gap];
            j -= gap;
         }
         ord[j] = cur;
      }
   }

   for(int i = 0; i < n; i++)
      CopyDeal(src[ord[i]], dst[i]);
}

//--- keeps computed values across rescans, matched by deal ticket
void MergeCalc(DealRec &nd[])
{
   int oldn = ArraySize(g_deals);
   if(oldn == 0) return;

   int idx[];
   ArrayResize(idx, oldn);
   for(int i = 0; i < oldn; i++) idx[i] = i;

   int gaps[] = {701, 301, 132, 57, 23, 10, 4, 1};
   int ng = ArraySize(gaps);
   for(int g = 0; g < ng; g++)
   {
      int gap = gaps[g];
      for(int i = gap; i < oldn; i++)
      {
         int cur = idx[i];
         int j = i;
         while(j >= gap && g_deals[cur].ticket < g_deals[idx[j - gap]].ticket)
         {
            idx[j] = idx[j - gap];
            j -= gap;
         }
         idx[j] = cur;
      }
   }

   for(int i = 0; i < ArraySize(nd); i++)
   {
      int lo = 0, hi = oldn - 1, found = -1;
      while(lo <= hi)
      {
         int mid = (lo + hi) / 2;
         long tk = g_deals[idx[mid]].ticket;
         if(tk == nd[i].ticket)
         {
            found = idx[mid];
            break;
         }
         if(tk < nd[i].ticket) lo = mid + 1;
         else                  hi = mid - 1;
      }
      if(found < 0) continue;
      if(g_retry && g_deals[found].src == SRC_NONE) continue;

      nd[i].calc = g_deals[found].calc;
      nd[i].src  = g_deals[found].src;
      nd[i].ref  = g_deals[found].ref;
      nd[i].pts  = g_deals[found].pts;
      nd[i].cost = g_deals[found].cost;
   }
}

//+------------------------------------------------------------------+
//| Trade construction                                               |
//+------------------------------------------------------------------+
void BuildTrades()
{
   ArrayResize(g_trades, 0);
   ArrayResize(g_td, 0);
   ArrayResize(g_tstart, 0);
   ArrayResize(g_tcount, 0);

   int n = ArraySize(g_deals);
   int i = 0;

   while(i < n)
   {
      long pid = g_deals[i].pos_id;
      int ti = ArraySize(g_trades);
      ArrayResize(g_trades, ti + 1);
      ArrayResize(g_tstart, ti + 1);
      ArrayResize(g_tcount, ti + 1);

      g_trades[ti].pos_id     = pid;
      g_trades[ti].gid        = g_deals[i].gid;
      g_trades[ti].sym        = g_deals[i].sym;
      g_trades[ti].dir        = (g_deals[i].entry == DEAL_ENTRY_IN)
                                ? g_deals[i].dtype
                                : ((g_deals[i].dtype == DEAL_TYPE_BUY) ? DEAL_TYPE_SELL : DEAL_TYPE_BUY);
      g_trades[ti].open_msc   = 0;
      g_trades[ti].close_msc  = 0;
      g_trades[ti].open_dt    = 0;
      g_trades[ti].close_dt   = 0;
      g_trades[ti].in_vol     = 0.0;
      g_trades[ti].out_vol    = 0.0;
      g_trades[ti].in_fill    = 0.0;
      g_trades[ti].in_ref     = 0.0;
      g_trades[ti].out_fill   = 0.0;
      g_trades[ti].out_ref    = 0.0;
      g_trades[ti].in_ref_ok  = false;
      g_trades[ti].out_ref_ok = false;
      g_trades[ti].legs_in    = 0;
      g_trades[ti].legs_out   = 0;
      g_trades[ti].pts        = 0.0;
      g_trades[ti].cost       = 0.0;
      g_trades[ti].pnl        = 0.0;
      g_trades[ti].src_mask   = 0;
      g_trades[ti].calc       = false;
      g_trades[ti].ok         = false;
      g_trades[ti].open       = false;

      g_tstart[ti] = ArraySize(g_td);
      int cnt = 0;

      while(i < n && g_deals[i].pos_id == pid)
      {
         int k = ArraySize(g_td);
         ArrayResize(g_td, k + 1);
         g_td[k] = i;
         cnt++;

         if(g_deals[i].entry == DEAL_ENTRY_IN)
         {
            g_trades[ti].gid = g_deals[i].gid;
            g_trades[ti].dir = g_deals[i].dtype;
            g_trades[ti].in_vol += g_deals[i].vol;
            g_trades[ti].legs_in++;
            if(g_trades[ti].open_msc == 0 || g_deals[i].msc < g_trades[ti].open_msc)
               g_trades[ti].open_msc = g_deals[i].msc;
         }
         else
         {
            g_trades[ti].out_vol += g_deals[i].vol;
            g_trades[ti].legs_out++;
            if(g_deals[i].msc > g_trades[ti].close_msc)
               g_trades[ti].close_msc = g_deals[i].msc;
         }
         i++;
      }

      g_tcount[ti] = cnt;
      if(g_trades[ti].open_msc == 0)  g_trades[ti].open_msc  = g_trades[ti].close_msc;
      if(g_trades[ti].close_msc == 0) g_trades[ti].close_msc = g_trades[ti].open_msc;
      g_trades[ti].open_dt  = (datetime)(g_trades[ti].open_msc / 1000);
      g_trades[ti].close_dt = (datetime)(g_trades[ti].close_msc / 1000);
      g_trades[ti].open     = (g_trades[ti].out_vol <= 0.0);
   }
}

//+------------------------------------------------------------------+
//| Slippage engine                                                  |
//+------------------------------------------------------------------+
bool TickRef(const string sym, const long setup_msc, const int dtype, double &ref)
{
   if(setup_msc <= 0) return false;
   if(InpMaxTickAgeDays > 0)
   {
      long age = (long)TimeCurrent() * 1000 - setup_msc;
      if(age > (long)InpMaxTickAgeDays * 86400000) return false;
   }

   MqlTick t[];
   long to   = setup_msc;
   long from = to - 4000;
   int  n    = CopyTicksRange(sym, t, COPY_TICKS_ALL, from, to);
   if(n <= 0)
   {
      from = to - 60000;
      n = CopyTicksRange(sym, t, COPY_TICKS_ALL, from, to);
   }
   if(n <= 0) return false;

   for(int i = n - 1; i >= 0; i--)
   {
      double p = (dtype == DEAL_TYPE_BUY) ? t[i].ask : t[i].bid;
      if(p <= 0.0) p = (t[i].bid > 0.0) ? t[i].bid : t[i].last;
      if(p > 0.0)
      {
         ref = p;
         return true;
      }
   }
   return false;
}

bool BarRef(const string sym, const long setup_msc, double &ref)
{
   if(!InpUseBarFallback) return false;
   datetime t = (datetime)(setup_msc / 1000);
   int shift = iBarShift(sym, PERIOD_M1, t, false);
   if(shift < 0) return false;

   MqlRates r[];
   int copied = CopyRates(sym, PERIOD_M1, shift, 2, r);
   if(copied <= 0) return false;

   double p = (copied >= 2) ? r[0].close : r[0].open;
   if(p <= 0.0) return false;
   ref = p;
   return true;
}

void CalcDealRef(const int di)
{
   if(di < 0 || di >= ArraySize(g_deals)) return;
   if(g_deals[di].calc) return;

   g_deals[di].calc = true;
   g_deals[di].src  = SRC_NONE;
   g_deals[di].ref  = 0.0;
   g_deals[di].pts  = 0.0;
   g_deals[di].cost = 0.0;

   string sym = g_deals[di].sym;
   if(sym == "") return;
   if(!(bool)SymbolInfoInteger(sym, SYMBOL_SELECT))
      SymbolSelect(sym, true);

   int  entry  = g_deals[di].entry;
   bool isExit = (entry == DEAL_ENTRY_OUT || entry == DEAL_ENTRY_OUT_BY || entry == DEAL_ENTRY_INOUT);

   int otype = g_deals[di].otype;
   bool pending = (otype == ORDER_TYPE_BUY_LIMIT || otype == ORDER_TYPE_SELL_LIMIT ||
                   otype == ORDER_TYPE_BUY_STOP  || otype == ORDER_TYPE_SELL_STOP  ||
                   otype == ORDER_TYPE_BUY_STOP_LIMIT || otype == ORDER_TYPE_SELL_STOP_LIMIT);

   double ref = 0.0;
   int    src = SRC_NONE;

   if(entry == DEAL_ENTRY_IN && pending && g_deals[di].oprice > 0.0)
   {
      ref = g_deals[di].oprice;
      src = SRC_ORD;
   }
   else if(isExit && g_deals[di].reason == DEAL_REASON_SL && g_deals[di].sl > 0.0)
   {
      ref = g_deals[di].sl;
      src = SRC_SL;
   }
   else if(isExit && g_deals[di].reason == DEAL_REASON_TP && g_deals[di].tp > 0.0)
   {
      ref = g_deals[di].tp;
      src = SRC_TP;
   }
   else
   {
      if(TickRef(sym, g_deals[di].osetup, g_deals[di].dtype, ref))
         src = SRC_TICK;
      else if(BarRef(sym, g_deals[di].osetup, ref))
         src = SRC_BAR;
   }

   if(ref <= 0.0) return;

   double point = SymbolInfoDouble(sym, SYMBOL_POINT);
   double tsize = SymbolInfoDouble(sym, SYMBOL_TRADE_TICK_SIZE);
   double tval  = SymbolInfoDouble(sym, SYMBOL_TRADE_TICK_VALUE);
   if(tval <= 0.0) tval = SymbolInfoDouble(sym, SYMBOL_TRADE_TICK_VALUE_LOSS);
   if(point <= 0.0) point = 0.00001;
   if(tsize <= 0.0) tsize = point;

   double diff = (g_deals[di].dtype == DEAL_TYPE_BUY)
                 ? (g_deals[di].price - ref)
                 : (ref - g_deals[di].price);

   g_deals[di].src  = src;
   g_deals[di].ref  = ref;
   g_deals[di].pts  = diff / point;
   g_deals[di].cost = (diff / tsize) * tval * g_deals[di].vol;
}

void AggregateTrade(const int ti)
{
   if(ti < 0 || ti >= ArraySize(g_trades)) return;

   int st  = g_tstart[ti];
   int cnt = g_tcount[ti];

   double pts = 0.0, cost = 0.0, pnl = 0.0;
   double vin = 0.0, winf = 0.0, winr = 0.0;
   double vout = 0.0, woutf = 0.0, woutr = 0.0;
   int    mask = 0, ncalc = 0, nok = 0;
   bool   inRef = true, outRef = true;

   for(int k = 0; k < cnt; k++)
   {
      int di = g_td[st + k];
      pnl += g_deals[di].net;

      if(!g_deals[di].calc) continue;
      ncalc++;

      if(g_deals[di].entry == DEAL_ENTRY_IN)
      {
         vin  += g_deals[di].vol;
         winf += g_deals[di].price * g_deals[di].vol;
         if(g_deals[di].src != SRC_NONE)
            winr += g_deals[di].ref * g_deals[di].vol;
         else
            inRef = false;
      }
      else
      {
         vout  += g_deals[di].vol;
         woutf += g_deals[di].price * g_deals[di].vol;
         if(g_deals[di].src != SRC_NONE)
            woutr += g_deals[di].ref * g_deals[di].vol;
         else
            outRef = false;
      }

      if(g_deals[di].src == SRC_NONE) continue;
      nok++;
      mask |= SrcBit(g_deals[di].src);
      pts  += g_deals[di].pts;
      cost += g_deals[di].cost;
   }

   g_trades[ti].calc       = (ncalc == cnt);
   g_trades[ti].ok         = (nok == cnt) && (cnt > 0);
   g_trades[ti].pts        = pts;
   g_trades[ti].cost       = cost;
   g_trades[ti].in_fill    = (vin > 0.0)  ? winf / vin   : 0.0;
   g_trades[ti].in_ref     = (vin > 0.0 && inRef) ? winr / vin : 0.0;
   g_trades[ti].in_ref_ok  = (vin > 0.0 && inRef);
   g_trades[ti].out_fill   = (vout > 0.0) ? woutf / vout : 0.0;
   g_trades[ti].out_ref    = (vout > 0.0 && outRef) ? woutr / vout : 0.0;
   g_trades[ti].out_ref_ok = (vout > 0.0 && outRef);
   if(g_trades[ti].open && g_trades[ti].pos_id > 0 &&
      PositionSelectByTicket((ulong)g_trades[ti].pos_id))
      pnl += PositionGetDouble(POSITION_PROFIT) + PositionGetDouble(POSITION_SWAP);

   g_trades[ti].src_mask   = mask;
   g_trades[ti].pnl        = pnl;
}

void AggregateAllTrades()
{
   for(int i = 0; i < ArraySize(g_trades); i++)
      AggregateTrade(i);
}

void CalcTrade(const int ti)
{
   if(ti < 0 || ti >= ArraySize(g_trades)) return;
   if(g_trades[ti].calc) return;

   int st  = g_tstart[ti];
   int cnt = g_tcount[ti];
   for(int k = 0; k < cnt; k++)
      CalcDealRef(g_td[st + k]);

   AggregateTrade(ti);
}

//+------------------------------------------------------------------+
//| Sorting / view / queue                                           |
//+------------------------------------------------------------------+
long TradeLast(const int ti)
{
   return(g_trades[ti].close_msc > 0) ? g_trades[ti].close_msc : g_trades[ti].open_msc;
}

void SortTradeOrder()
{
   int n = ArraySize(g_trades);
   ArrayResize(g_order, n);
   for(int i = 0; i < n; i++) g_order[i] = i;
   if(n < 2) return;

   int gaps[] = {701, 301, 132, 57, 23, 10, 4, 1};
   int ng = ArraySize(gaps);
   for(int g = 0; g < ng; g++)
   {
      int gap = gaps[g];
      for(int i = gap; i < n; i++)
      {
         int cur = g_order[i];
         int j = i;
         while(j >= gap && TradeLast(cur) < TradeLast(g_order[j - gap]))
         {
            g_order[j] = g_order[j - gap];
            j -= gap;
         }
         g_order[j] = cur;
      }
   }
}

void RebuildView()
{
   ArrayResize(g_view, 0, 1024);
   if(g_sel < 0 || g_sel >= ArraySize(g_groups))
   {
      g_pages = 1;
      g_page  = 0;
      return;
   }

   for(int k = ArraySize(g_order) - 1; k >= 0; k--)
   {
      int ti = g_order[k];
      if(g_trades[ti].gid != g_sel) continue;
      int v = ArraySize(g_view);
      ArrayResize(g_view, v + 1);
      g_view[v] = ti;
   }

   int cnt = ArraySize(g_view);
   int per = (g_rows > 0) ? g_rows : 1;
   g_pages = (cnt + per - 1) / per;
   if(g_pages < 1) g_pages = 1;
   if(g_page >= g_pages) g_page = g_pages - 1;
   if(g_page < 0) g_page = 0;
}

void AddCalc(const int ti)
{
   int k = ArraySize(g_calc);
   ArrayResize(g_calc, k + 1);
   g_calc[k] = ti;
}

void QueueCalc()
{
   ArrayResize(g_calc, 0, 256);
   int n     = ArraySize(g_view);
   int start = g_page * g_rows;

   for(int i = start; i < start + g_rows && i < n; i++)
      if(!g_trades[g_view[i]].calc)
         AddCalc(g_view[i]);

   for(int i = 0; i < n; i++)
   {
      if(i >= start && i < start + g_rows) continue;
      if(!g_trades[g_view[i]].calc)
         AddCalc(g_view[i]);
   }

   // While dashboard sync is enabled, work through every other EA's trades too so
   // slippage can be uploaded for the complete account history, not only the visible tab.
   if(InpSyncDashboard && InpSlippageSyncUrl != "")
      for(int i = 0; i < ArraySize(g_trades); i++)
         if(!g_trades[i].calc && g_trades[i].gid != g_sel)
            AddCalc(i);
}

//+------------------------------------------------------------------+
//| Layout                                                           |
//+------------------------------------------------------------------+
void Layout()
{
   int w = (int)ChartGetInteger(0, CHART_WIDTH_IN_PIXELS);
   int h = (int)ChartGetInteger(0, CHART_HEIGHT_IN_PIXELS);
   if(w < 900) w = 900;
   if(h < 560) h = 560;

   g_W = w;
   g_H = h;
   g_side = (w < 1200) ? 260 : 300;

   g_cx = g_side + 22;
   g_cw = g_W - g_cx - 22;
   g_chy = TOP_H + HEAD_H;
   g_thy = g_chy + CHART_H;
   g_y0  = g_thy + TH_H;

   int avail = g_H - g_y0 - FOOT_H - 6;
   g_rows = avail / ROW_H;
   if(g_rows < 3)          g_rows = 3;
   if(g_rows > MAX_ROWS)   g_rows = MAX_ROWS;

   for(int i = 0; i < NCOL; i++)
      g_col[i] = g_cx + (int)(g_cw * g_frac[i]);

   g_ea_y0 = TOP_H + 52;
   g_ea_vis = (g_H - g_ea_y0 - 56) / EA_H;
   if(g_ea_vis < 1)        g_ea_vis = 1;
   if(g_ea_vis > MAX_EAS)  g_ea_vis = MAX_EAS;
}

//+------------------------------------------------------------------+
//| Object primitives                                                |
//+------------------------------------------------------------------+
void SetRect(const string id, const int x, const int y, const int w, const int h,
             const color bg, const color bd)
{
   string n = PFX + id;
   if(ObjectFind(0, n) < 0)
      if(!ObjectCreate(0, n, OBJ_RECTANGLE_LABEL, 0, 0, 0))
         return;

   ObjectSetInteger(0, n, OBJPROP_CORNER, CORNER_LEFT_UPPER);
   ObjectSetInteger(0, n, OBJPROP_XDISTANCE, x);
   ObjectSetInteger(0, n, OBJPROP_YDISTANCE, y);
   ObjectSetInteger(0, n, OBJPROP_XSIZE, w);
   ObjectSetInteger(0, n, OBJPROP_YSIZE, h);
   ObjectSetInteger(0, n, OBJPROP_BGCOLOR, bg);
   ObjectSetInteger(0, n, OBJPROP_BORDER_TYPE, BORDER_FLAT);
   ObjectSetInteger(0, n, OBJPROP_COLOR, bd);
   ObjectSetInteger(0, n, OBJPROP_WIDTH, 1);
   ObjectSetInteger(0, n, OBJPROP_BACK, false);
   ObjectSetInteger(0, n, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, n, OBJPROP_SELECTED, false);
   ObjectSetInteger(0, n, OBJPROP_HIDDEN, true);
   ObjectSetInteger(0, n, OBJPROP_ZORDER, 0);
   ObjectSetInteger(0, n, OBJPROP_TIMEFRAMES, OBJ_ALL_PERIODS);
}

void SetLbl(const string id, const int x, const int y, const string text,
            const color clr, const int size, const string font = "Arial",
            const ENUM_ANCHOR_POINT anchor = ANCHOR_LEFT_UPPER)
{
   string n = PFX + id;
   if(ObjectFind(0, n) < 0)
      if(!ObjectCreate(0, n, OBJ_LABEL, 0, 0, 0))
         return;

   ObjectSetInteger(0, n, OBJPROP_CORNER, CORNER_LEFT_UPPER);
   ObjectSetInteger(0, n, OBJPROP_XDISTANCE, x);
   ObjectSetInteger(0, n, OBJPROP_YDISTANCE, y);
   ObjectSetInteger(0, n, OBJPROP_ANCHOR, anchor);
   ObjectSetString(0, n, OBJPROP_TEXT, text);
   ObjectSetInteger(0, n, OBJPROP_COLOR, clr);
   ObjectSetInteger(0, n, OBJPROP_FONTSIZE, size);
   ObjectSetString(0, n, OBJPROP_FONT, font);
   ObjectSetInteger(0, n, OBJPROP_SELECTABLE, false);
   ObjectSetInteger(0, n, OBJPROP_HIDDEN, true);
   ObjectSetInteger(0, n, OBJPROP_BACK, false);
   ObjectSetInteger(0, n, OBJPROP_ZORDER, 0);
   ObjectSetInteger(0, n, OBJPROP_TIMEFRAMES, OBJ_ALL_PERIODS);
}

void SetVis(const string id, const bool vis)
{
   ObjectSetInteger(0, PFX + id, OBJPROP_TIMEFRAMES,
                    vis ? OBJ_ALL_PERIODS : OBJ_NO_PERIODS);
}

//+------------------------------------------------------------------+
//| UI creation                                                      |
//+------------------------------------------------------------------+
void CreateUI()
{
   SetRect("bg_all", 0, 0, g_W, g_H, CLR_BG, CLR_BG);
   SetRect("t_bg", 0, 0, g_W, TOP_H, CLR_BAR, CLR_BAR);
   SetRect("t_accent", 0, 0, g_W, 2, CLR_BLUE, CLR_BLUE);
   SetRect("t_line", 0, TOP_H - 1, g_W, 1, CLR_BORDER, CLR_BORDER);
   SetLbl("t_title", 24, 14, "SLIPPAGE INSPECTOR", CLR_TEXT, 13, "Arial Bold");
   SetLbl("t_sub", 24, 35, "whole-trade execution quality   |   red = worse fill   |   green = better fill",
          CLR_MUT, 8);
   SetLbl("t_acct", g_W - 150, 21, "", CLR_DIM, 8, "Arial", ANCHOR_RIGHT_UPPER);
   SetRect("t_ref", g_W - 126, 15, 102, 27, CLR_ROW_A, CLR_BORDER);
   SetLbl("t_reft", g_W - 75, 22, "REFRESH", CLR_DIM, 8, "Arial Bold", ANCHOR_CENTER);

   SetRect("s_bg", 0, TOP_H, g_side, g_H - TOP_H, CLR_SIDE, CLR_SIDE);
   SetRect("s_line", g_side - 1, TOP_H, 1, g_H - TOP_H, CLR_BORDER, CLR_BORDER);
   SetLbl("s_hdr", 20, TOP_H + 18, "EXPERTS", CLR_MUT, 8, "Arial Bold");
   SetLbl("s_cnt", g_side - 20, TOP_H + 18, "0", CLR_MUT, 8, "Arial Bold", ANCHOR_RIGHT_UPPER);

   for(int i = 0; i < MAX_EAS; i++)
   {
      string is = IntegerToString(i);
      SetRect("e" + is + "bg", 0, g_ea_y0 + i * EA_H, g_side - 1, EA_H - 2, CLR_SIDE, CLR_SIDE);
      SetRect("e" + is + "bar", 0, g_ea_y0 + i * EA_H, 3, EA_H - 2, CLR_BLUE, CLR_BLUE);
      SetLbl("e" + is + "n", 20, g_ea_y0 + i * EA_H + 11, "", CLR_TEXT, 10, "Arial Bold");
      SetLbl("e" + is + "s", 20, g_ea_y0 + i * EA_H + 31, "", CLR_DIM, 8);
   }

   SetRect("s_prev", 16, g_H - 40, 24, 22, CLR_ROW_A, CLR_BORDER);
   SetLbl("s_prevt", 28, g_H - 29, "<", CLR_DIM, 9, "Arial Bold", ANCHOR_CENTER);
   SetLbl("s_page", g_side / 2, g_H - 30, "", CLR_MUT, 8, "Arial Bold", ANCHOR_CENTER);
   SetRect("s_next", g_side - 40, g_H - 40, 24, 22, CLR_ROW_A, CLR_BORDER);
   SetLbl("s_nextt", g_side - 28, g_H - 29, ">", CLR_DIM, 9, "Arial Bold", ANCHOR_CENTER);

   SetLbl("h_name", g_cx, TOP_H + 14, "", CLR_TEXT, 15, "Arial Bold");
   SetLbl("h_sub", g_cx, TOP_H + 42, "", CLR_DIM, 8);

   for(int i = 0; i < 5; i++)
   {
      string is = IntegerToString(i);
      SetLbl("st" + is + "v", g_W - 22, TOP_H + 14, "-", CLR_MUT, 13, "Arial Bold", ANCHOR_RIGHT_UPPER);
      SetLbl("st" + is + "c", g_W - 22, TOP_H + 40, "", CLR_MUT, 7, "Arial Bold", ANCHOR_RIGHT_UPPER);
   }

   SetRect("ch_bg", g_cx, g_chy, g_cw, CHART_H, CLR_CHART, CLR_BORDER);
   SetLbl("ch_title", g_cx + 14, g_chy + 10, "AVG SLIPPAGE PER DAY", CLR_MUT, 8, "Arial Bold");
   SetLbl("ch_cap", g_cx + g_cw - 14, g_chy + 10, "", CLR_MUT, 8, "Arial", ANCHOR_RIGHT_UPPER);
   SetRect("ch_zero", g_cx, g_chy + 50, 10, 1, CLR_GRID, CLR_GRID);
   SetLbl("ch_ymax", g_cx, g_chy + 30, "", CLR_MUT, 7);
   SetLbl("ch_ymin", g_cx, g_chy + 90, "", CLR_MUT, 7);
   SetLbl("ch_msg", g_cx + g_cw / 2, g_chy + CHART_H / 2, "", CLR_MUT, 8, "Arial", ANCHOR_CENTER);
   for(int i = 0; i < 5; i++)
      SetLbl("ch_x" + IntegerToString(i), g_cx, g_chy + 100, "", CLR_MUT, 7, "Arial", ANCHOR_CENTER);
   for(int i = 0; i < MAX_BARS; i++)
   {
      SetRect("ch_b" + IntegerToString(i), 0, 0, 4, 4, CLR_RED, CLR_RED);
      SetVis("ch_b" + IntegerToString(i), false);
   }

   SetRect("th_rule", 0, g_thy, g_W, 1, CLR_BORDER, CLR_BORDER);

   string hdr[NCOL] = {"OPENED", "SYMBOL", "DIR", "LOTS", "REF IN", "FILL IN",
                       "REF OUT", "FILL OUT", "SLIP PTS", "SLIP COST", "P&L", "SRC", "STATUS"};
   for(int i = 0; i < NCOL; i++)
   {
      ENUM_ANCHOR_POINT a = (i <= C_DIR) ? ANCHOR_LEFT_UPPER : ANCHOR_RIGHT_UPPER;
      SetLbl("th" + IntegerToString(i), g_col[i], g_thy + 8, hdr[i], CLR_MUT, 8, "Arial Bold", a);
   }

   for(int r = 0; r < MAX_ROWS; r++)
   {
      string rs = IntegerToString(r);
      SetRect("r" + rs + "_bg", 0, 0, 10, 10, CLR_ROW_A, CLR_ROW_A);
      for(int c = 0; c < NCOL; c++)
      {
         ENUM_ANCHOR_POINT a = (c <= C_DIR) ? ANCHOR_LEFT_UPPER : ANCHOR_RIGHT_UPPER;
         SetLbl("r" + rs + "_c" + IntegerToString(c), 0, 0, "", CLR_TEXT, 9, "Arial", a);
      }
   }

   SetRect("f_line", 0, g_H - FOOT_H, g_W, 1, CLR_BORDER, CLR_BORDER);
   SetLbl("f_txt", g_side + 22, g_H - FOOT_H + 14, "", CLR_MUT, 8);
   SetRect("f_prev", g_W - 190, g_H - FOOT_H + 8, 30, 24, CLR_ROW_A, CLR_BORDER);
   SetLbl("f_prevt", g_W - 175, g_H - FOOT_H + 15, "<", CLR_DIM, 10, "Arial Bold", ANCHOR_CENTER);
   SetLbl("f_page", g_W - 100, g_H - FOOT_H + 14, "1 / 1", CLR_DIM, 8, "Arial Bold", ANCHOR_RIGHT_UPPER);
   SetRect("f_next", g_W - 70, g_H - FOOT_H + 8, 30, 24, CLR_ROW_A, CLR_BORDER);
   SetLbl("f_nextt", g_W - 55, g_H - FOOT_H + 15, ">", CLR_TEXT, 10, "Arial Bold", ANCHOR_CENTER);
}

//+------------------------------------------------------------------+
//| Painting                                                         |
//+------------------------------------------------------------------+
void PaintTop()
{
   SetRect("bg_all", 0, 0, g_W, g_H, CLR_BG, CLR_BG);
   SetRect("t_bg", 0, 0, g_W, TOP_H, CLR_BAR, CLR_BAR);
   SetRect("t_accent", 0, 0, g_W, 2, CLR_BLUE, CLR_BLUE);
   SetRect("t_line", 0, TOP_H - 1, g_W, 1, CLR_BORDER, CLR_BORDER);
   SetLbl("t_title", 24, 14, "SLIPPAGE INSPECTOR", CLR_TEXT, 13, "Arial Bold");
   SetLbl("t_acct", g_W - 150, 21,
          "MT5  |  " + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "  |  " + g_ccy,
          CLR_DIM, 8, "Arial", ANCHOR_RIGHT_UPPER);
   SetRect("t_ref", g_W - 126, 15, 102, 27,
           (g_hover == "refresh") ? CLR_HOVER : CLR_ROW_A, CLR_BORDER);
   SetLbl("t_reft", g_W - 75, 22, "REFRESH", CLR_DIM, 8, "Arial Bold", ANCHOR_CENTER);
}

void PaintSidebar()
{
   SetRect("s_bg", 0, TOP_H, g_side, g_H - TOP_H, CLR_SIDE, CLR_SIDE);
   SetRect("s_line", g_side - 1, TOP_H, 1, g_H - TOP_H, CLR_BORDER, CLR_BORDER);
   SetLbl("s_hdr", 20, TOP_H + 18, "EXPERTS", CLR_MUT, 8, "Arial Bold");
   SetLbl("s_cnt", g_side - 20, TOP_H + 18, IntegerToString(ArraySize(g_groups)),
          CLR_MUT, 8, "Arial Bold", ANCHOR_RIGHT_UPPER);

   int n = ArraySize(g_groups);
   int epages = (n + g_ea_vis - 1) / g_ea_vis;
   if(epages < 1) epages = 1;
   if(g_ea_page >= epages) g_ea_page = epages - 1;
   if(g_ea_page < 0) g_ea_page = 0;

   int first = g_ea_page * g_ea_vis;

   for(int i = 0; i < MAX_EAS; i++)
   {
      string is = IntegerToString(i);
      int gi = first + i;
      if(i >= g_ea_vis || gi >= n)
      {
         SetVis("e" + is + "bg", false);
         SetVis("e" + is + "bar", false);
         SetVis("e" + is + "n", false);
         SetVis("e" + is + "s", false);
         continue;
      }

      int y = g_ea_y0 + i * EA_H;
      bool sel = (gi == g_sel);
      bool hov = (g_hover == "ea" + is);
      SetRect("e" + is + "bg", 0, y, g_side - 1, EA_H - 2,
              sel ? CLR_ROW_SEL : (hov ? CLR_HOVER : CLR_SIDE), CLR_SIDE);
      SetRect("e" + is + "bar", 0, y, 3, EA_H - 2, CLR_BLUE, CLR_BLUE);
      SetVis("e" + is + "bar", sel);
      SetLbl("e" + is + "n", 20, y + 11, GroupName(gi),
             sel ? CLR_TEXT : (g_groups[gi].count > 0 ? CLR_DIM : CLR_MUT), 10, "Arial Bold");
      SetLbl("e" + is + "s", 20, y + 31, GroupSub(gi),
             g_groups[gi].count > 0 ? CLR_DIM : CLR_MUT, 8);
   }

   int pages = (n + g_ea_vis - 1) / g_ea_vis;
   if(pages < 1) pages = 1;
   bool multi = (pages > 1);

   SetVis("s_prev", multi);
   SetVis("s_prevt", multi);
   SetVis("s_page", multi);
   SetVis("s_next", multi);
   SetVis("s_nextt", multi);
   if(!multi) return;

   int y = g_H - 40;
   SetRect("s_prev", 16, y, 24, 22, (g_hover == "s_prev" && g_ea_page > 0) ? CLR_HOVER : CLR_ROW_A, CLR_BORDER);
   SetRect("s_next", g_side - 40, y, 24, 22,
           (g_hover == "s_next" && g_ea_page < pages - 1) ? CLR_HOVER : CLR_ROW_A, CLR_BORDER);
   SetLbl("s_prevt", 28, y + 11, "<", (g_ea_page > 0) ? CLR_TEXT : CLR_MUT, 9, "Arial Bold", ANCHOR_CENTER);
   SetLbl("s_nextt", g_side - 28, y + 11, ">", (g_ea_page < pages - 1) ? CLR_TEXT : CLR_MUT, 9, "Arial Bold", ANCHOR_CENTER);
   SetLbl("s_page", g_side / 2, y + 10, StringFormat("%d / %d", g_ea_page + 1, pages),
          CLR_MUT, 8, "Arial Bold", ANCHOR_CENTER);
}

void PaintHeader()
{
   int n = ArraySize(g_view);
   int ok = 0, na = 0;
   double sum_pts = 0.0, sum_cost = 0.0, worst = 0.0, sum_pnl = 0.0;
   bool have = false;

   for(int i = 0; i < n; i++)
   {
      int ti = g_view[i];
      sum_pnl += g_trades[ti].pnl;
      if(!g_trades[ti].calc) continue;
      if(!g_trades[ti].ok)
      {
         na++;
         continue;
      }
      ok++;
      sum_pts  += g_trades[ti].pts;
      sum_cost += g_trades[ti].cost;
      if(!have || g_trades[ti].pts > worst)
      {
         worst = g_trades[ti].pts;
         have  = true;
      }
   }

   int bx = g_W - 22;
   bool wide = (g_W >= 1240);
   int shown = wide ? 5 : 4;
   int room = (bx - (shown - 1) * 140) - g_cx - 24;
   int maxlen = room / 8;
   if(maxlen < 14) maxlen = 14;
   if(maxlen > 44) maxlen = 44;

   string name = (g_sel >= 0) ? GroupName(g_sel, maxlen) : "No experts";
   SetLbl("h_name", g_cx, TOP_H + 14, name, CLR_TEXT, 15, "Arial Bold");

   string sub = "";
   if(g_sel >= 0)
   {
      sub = g_groups[g_sel].magic_label;
      if(sub != "") sub += "   |   ";
      sub += IntegerToString(n) + " trades";
      if(n > 0)
      {
         long last = TradeLast(g_view[0]);
         sub += "   |   last " + FmtDT((datetime)(last / 1000));
      }
   }
   SetLbl("h_sub", g_cx, TOP_H + 42, sub, CLR_DIM, 8);

   double avg = (ok > 0) ? -sum_pts / ok : 0.0;
   double net = -sum_cost;
   double wst = have ? -worst : 0.0;

   string txt[5];
   string cap[5];
   color  col[5];

   txt[0] = IntegerToString(n);
   cap[0] = "TRADES";
   col[0] = CLR_TEXT;

   txt[1] = (ok > 0) ? FmtSigned(avg, 1, false) + " pts" : "-";
   cap[1] = "AVG SLIP";
   col[1] = (ok > 0) ? SlipColor(avg, 1) : CLR_MUT;

   txt[2] = (ok > 0) ? FmtSigned(net, 2, true) : "-";
   cap[2] = (g_money == "") ? "SLIP COST " + g_ccy : "SLIP COST";
   col[2] = (ok > 0) ? SlipColor(net, 2) : CLR_MUT;

   txt[3] = (n > 0) ? FmtSigned(sum_pnl, 2, true) : "-";
   cap[3] = "NET P&L";
   col[3] = (n > 0) ? SlipColor(sum_pnl, 2) : CLR_MUT;

   txt[4] = have ? FmtSigned(wst, 1, false) + " pts" : "-";
   cap[4] = (na > 0) ? "WORST (" + IntegerToString(na) + " n/a)" : "WORST";
   col[4] = have ? SlipColor(wst, 1) : CLR_MUT;

   int x0 = bx - (shown - 1) * 140;
   for(int i = 0; i < shown; i++)
   {
      int x = x0 + i * 140;
      SetLbl("st" + IntegerToString(i) + "v", x, TOP_H + 14, txt[i], col[i], 13, "Arial Bold",
             ANCHOR_RIGHT_UPPER);
      SetLbl("st" + IntegerToString(i) + "c", x, TOP_H + 40, cap[i], CLR_MUT, 7, "Arial Bold",
             ANCHOR_RIGHT_UPPER);
   }
   for(int i = shown; i < 5; i++)
   {
      SetVis("st" + IntegerToString(i) + "v", false);
      SetVis("st" + IntegerToString(i) + "c", false);
   }
}

void PaintTableHead()
{
   SetRect("th_rule", 0, g_thy, g_W, 1, CLR_BORDER, CLR_BORDER);
   string hdr[NCOL] = {"OPENED", "SYMBOL", "DIR", "LOTS", "REF IN", "FILL IN",
                       "REF OUT", "FILL OUT", "SLIP PTS", "SLIP COST", "P&L", "SRC", "STATUS"};
   for(int i = 0; i < NCOL; i++)
   {
      ENUM_ANCHOR_POINT a = (i <= C_DIR) ? ANCHOR_LEFT_UPPER : ANCHOR_RIGHT_UPPER;
      SetLbl("th" + IntegerToString(i), g_col[i], g_thy + 8, hdr[i], CLR_MUT, 8, "Arial Bold", a);
   }
}

string TradeSrc(const int ti)
{
   if(!g_trades[ti].calc) return "";
   if(!g_trades[ti].ok)   return "n/a";

   int m = g_trades[ti].src_mask;
   if(m == 0) return "n/a";

   int only = 0, count = 0;
   for(int s = 1; s <= 5; s++)
      if((m & SrcBit(s)) != 0)
      {
         only = s;
         count++;
      }
   if(count == 1) return SrcName(only);
   return "MIX";
}

void PaintRows()
{
   int n     = ArraySize(g_view);
   int start = g_page * g_rows;

   for(int r = 0; r < MAX_ROWS; r++)
   {
      string rs = IntegerToString(r);
      if(r >= g_rows || start + r >= n)
      {
         SetVis("r" + rs + "_bg", false);
         for(int c = 0; c < NCOL; c++)
            SetVis("r" + rs + "_c" + IntegerToString(c), false);
         continue;
      }

      int ti = g_view[start + r];
      int y  = g_y0 + r * ROW_H;
      bool hov = (g_hover == "row" + rs);

      SetRect("r" + rs + "_bg", g_side + 12, y, g_W - g_side - 24, ROW_H - 2,
              hov ? CLR_HOVER : ((r % 2 == 0) ? CLR_ROW_A : CLR_ROW_B),
              hov ? CLR_HOVER : ((r % 2 == 0) ? CLR_ROW_A : CLR_ROW_B));

      int dg = (int)SymbolInfoInteger(g_trades[ti].sym, SYMBOL_DIGITS);
      if(dg < 0 || dg > 8) dg = 5;

      string refIn   = g_trades[ti].in_ref_ok ? DoubleToString(g_trades[ti].in_ref, dg) : "-";
      string fillIn  = (g_trades[ti].in_vol > 0.0) ? DoubleToString(g_trades[ti].in_fill, dg) : "-";
      string refOut  = g_trades[ti].out_ref_ok ? DoubleToString(g_trades[ti].out_ref, dg) : "-";
      string fillOut = (g_trades[ti].out_vol > 0.0) ? DoubleToString(g_trades[ti].out_fill, dg) : "-";

      string pts = "...", cost = "...";
      color  pc = CLR_MUT, cc = CLR_MUT;
      if(g_trades[ti].calc)
      {
         if(g_trades[ti].ok)
         {
            double pl_pts  = -g_trades[ti].pts;
            double pl_cost = -g_trades[ti].cost;
            pts  = FmtSigned(pl_pts, 1, false);
            cost = FmtSigned(pl_cost, 2, true);
            pc   = SlipColor(pl_pts, 1);
            cc   = SlipColor(pl_cost, 2);
         }
         else
         {
            pts = "-";
            cost = "-";
         }
      }

      string st = "closed";
      color  sc = CLR_MUT;
      if(g_trades[ti].open)
      {
         st = "open";
         sc = CLR_AMBER;
      }
      else if(g_trades[ti].out_vol + 0.0000001 < g_trades[ti].in_vol)
         st = "partial";

      double pl_pnl = g_trades[ti].pnl;

      SetLbl("r" + rs + "_c0", g_col[C_OPENED], y + 9, FmtDT(g_trades[ti].open_dt), CLR_DIM, 8);
      SetLbl("r" + rs + "_c1", g_col[C_SYMBOL], y + 9, g_trades[ti].sym, CLR_TEXT, 9, "Arial Bold");
      SetLbl("r" + rs + "_c2", g_col[C_DIR], y + 9,
             (g_trades[ti].dir == DEAL_TYPE_BUY) ? "BUY" : "SELL",
             (g_trades[ti].dir == DEAL_TYPE_BUY) ? CLR_BUY : CLR_SELL, 8, "Arial Bold");
      SetLbl("r" + rs + "_c3", g_col[C_LOTS], y + 9, DoubleToString(g_trades[ti].in_vol, 2),
             CLR_DIM, 9, "Arial", ANCHOR_RIGHT_UPPER);
      SetLbl("r" + rs + "_c4", g_col[C_REFIN], y + 9, refIn, CLR_MUT, 9, "Arial", ANCHOR_RIGHT_UPPER);
      SetLbl("r" + rs + "_c5", g_col[C_FILLIN], y + 9, fillIn, CLR_TEXT, 9, "Arial", ANCHOR_RIGHT_UPPER);
      SetLbl("r" + rs + "_c6", g_col[C_REFOUT], y + 9, refOut, CLR_MUT, 9, "Arial", ANCHOR_RIGHT_UPPER);
      SetLbl("r" + rs + "_c7", g_col[C_FILLOUT], y + 9, fillOut, CLR_TEXT, 9, "Arial", ANCHOR_RIGHT_UPPER);
      SetLbl("r" + rs + "_c8", g_col[C_PTS], y + 9, pts, pc, 9, "Arial Bold", ANCHOR_RIGHT_UPPER);
      SetLbl("r" + rs + "_c9", g_col[C_COST], y + 9, cost, cc, 9, "Arial Bold", ANCHOR_RIGHT_UPPER);
      SetLbl("r" + rs + "_c10", g_col[C_PNL], y + 9, FmtSigned(pl_pnl, 2, true), SlipColor(pl_pnl, 2),
             9, "Arial Bold", ANCHOR_RIGHT_UPPER);
      SetLbl("r" + rs + "_c11", g_col[C_SRC], y + 9, TradeSrc(ti), CLR_MUT, 7, "Arial Bold", ANCHOR_RIGHT_UPPER);
      SetLbl("r" + rs + "_c12", g_col[C_STATUS], y + 9, st, sc, 7, "Arial Bold", ANCHOR_RIGHT_UPPER);
   }
}

void PaintFooter()
{
   SetRect("f_line", 0, g_H - FOOT_H, g_W, 1, CLR_BORDER, CLR_BORDER);

   int n = ArraySize(g_view);
   string s;
   if(n == 0)
      s = "No trades for this expert";
   else
      s = StringFormat("Showing %d-%d of %d   |   newest first",
                       g_page * g_rows + 1, (int)MathMin((g_page + 1) * g_rows, n), n);
   SetLbl("f_txt", g_side + 22, g_H - FOOT_H + 14, s, CLR_MUT, 8);

   bool pv = (g_page > 0);
   bool nx = (g_page < g_pages - 1);

   SetRect("f_prev", g_W - 190, g_H - FOOT_H + 8, 30, 24,
           (pv && g_hover == "prev") ? CLR_HOVER : CLR_ROW_A, pv ? CLR_BORDER : CLR_ROW_A);
   SetRect("f_next", g_W - 70, g_H - FOOT_H + 8, 30, 24,
           (nx && g_hover == "next") ? CLR_HOVER : CLR_ROW_A, nx ? CLR_BORDER : CLR_ROW_A);
   SetLbl("f_prevt", g_W - 175, g_H - FOOT_H + 15, "<", pv ? CLR_TEXT : CLR_MUT, 10, "Arial Bold", ANCHOR_CENTER);
   SetLbl("f_nextt", g_W - 55, g_H - FOOT_H + 15, ">", nx ? CLR_TEXT : CLR_MUT, 10, "Arial Bold", ANCHOR_CENTER);
   SetLbl("f_page", g_W - 100, g_H - FOOT_H + 14, StringFormat("%d / %d", g_page + 1, g_pages),
          CLR_DIM, 8, "Arial Bold", ANCHOR_RIGHT_UPPER);
}

void PaintEaHover()
{
   int n = ArraySize(g_groups);
   int first = g_ea_page * g_ea_vis;
   for(int i = 0; i < g_ea_vis; i++)
   {
      int gi = first + i;
      if(gi >= n) break;
      string is = IntegerToString(i);
      bool sel = (gi == g_sel);
      bool hov = (g_hover == "ea" + is);
      SetRect("e" + is + "bg", 0, g_ea_y0 + i * EA_H, g_side - 1, EA_H - 2,
              sel ? CLR_ROW_SEL : (hov ? CLR_HOVER : CLR_SIDE), CLR_SIDE);
   }
}

void PaintRowBgOnly()
{
   int n = ArraySize(g_view);
   int start = g_page * g_rows;
   for(int r = 0; r < g_rows; r++)
   {
      if(start + r >= n) break;
      string rs = IntegerToString(r);
      bool hov = (g_hover == "row" + rs);
      SetRect("r" + rs + "_bg", g_side + 12, g_y0 + r * ROW_H, g_W - g_side - 24, ROW_H - 2,
              hov ? CLR_HOVER : ((r % 2 == 0) ? CLR_ROW_A : CLR_ROW_B),
              hov ? CLR_HOVER : ((r % 2 == 0) ? CLR_ROW_A : CLR_ROW_B));
   }
}

string FmtDay(const long day)
{
   MqlDateTime s;
   TimeToStruct((datetime)(day * 86400), s);
   return StringFormat("%02d.%02d", s.day, s.mon);
}

void PaintChart()
{
   SetRect("ch_bg", g_cx, g_chy, g_cw, CHART_H, CLR_CHART, CLR_BORDER);
   SetLbl("ch_title", g_cx + 14, g_chy + 10, "AVG SLIPPAGE PER DAY", CLR_MUT, 8, "Arial Bold");

   int px0 = g_cx + 14;
   int px1 = g_cx + g_cw - 54;
   int py0 = g_chy + 28;
   int py1 = g_chy + CHART_H - 24;
   int w = px1 - px0;
   int h = py1 - py0;

   //--- first / last day with usable slippage for the selected expert
   long minD = 0, maxD = 0;
   bool have = false;
   int  n = ArraySize(g_order);

   for(int k = 0; k < n; k++)
   {
      int ti = g_order[k];
      if(g_trades[ti].gid != g_sel) continue;
      if(!g_trades[ti].calc || !g_trades[ti].ok) continue;
      long d = (long)g_trades[ti].open_dt / 86400;
      if(!have)
      {
         minD = d;
         maxD = d;
         have = true;
      }
      else
      {
         if(d < minD) minD = d;
         if(d > maxD) maxD = d;
      }
   }

   if(!have)
   {
      for(int i = 0; i < MAX_BARS; i++)
         SetVis("ch_b" + IntegerToString(i), false);
      for(int i = 0; i < 5; i++)
         SetVis("ch_x" + IntegerToString(i), false);
      SetVis("ch_zero", false);
      SetVis("ch_ymax", false);
      SetVis("ch_ymin", false);
      SetLbl("ch_cap", g_cx + g_cw - 14, g_chy + 10, "", CLR_MUT, 8, "Arial", ANCHOR_RIGHT_UPPER);
      SetLbl("ch_msg", g_cx + g_cw / 2, g_chy + CHART_H / 2,
             "waiting for slippage data...", CLR_MUT, 8, "Arial", ANCHOR_CENTER);
      SetVis("ch_msg", true);
      return;
   }
   SetVis("ch_msg", false);

   if(maxD - minD + 1 > MAX_BARS)
      minD = maxD - MAX_BARS + 1;

   int span = (int)(maxD - minD + 1);
   if(span < 1) span = 1;

   double sum[];
   int    cnt[];
   ArrayResize(sum, span);
   ArrayResize(cnt, span);
   ArrayInitialize(sum, 0.0);
   ArrayInitialize(cnt, 0);

   for(int k = 0; k < n; k++)
   {
      int ti = g_order[k];
      if(g_trades[ti].gid != g_sel) continue;
      if(!g_trades[ti].calc || !g_trades[ti].ok) continue;
      int idx = (int)((long)g_trades[ti].open_dt / 86400 - minD);
      if(idx < 0 || idx >= span) continue;
      sum[idx] += g_trades[ti].pts;
      cnt[idx]++;
   }

   double vmin = 0.0, vmax = 0.0;
   for(int i = 0; i < span; i++)
      if(cnt[i] > 0)
      {
         double v = -sum[i] / cnt[i];
         if(v < vmin) vmin = v;
         if(v > vmax) vmax = v;
      }
   if(vmax - vmin < 0.0001)
   {
      vmax += 1.0;
      vmin -= 1.0;
   }
   double pad = (vmax - vmin) * 0.18;
   vmin -= pad;
   vmax += pad;

   int yz = (int)(py1 - (0.0 - vmin) / (vmax - vmin) * h);
   SetRect("ch_zero", px0, yz, w, 1, CLR_GRID, CLR_GRID);
   SetVis("ch_zero", true);

   double slot = (double)w / span;
   int barW = (int)(slot * 0.62);
   if(barW < 3)  barW = 3;
   if(barW > 22) barW = 22;

   int bi = 0;
   for(int i = 0; i < span && bi < MAX_BARS; i++)
   {
      if(cnt[i] <= 0) continue;

      double v  = -sum[i] / cnt[i];
      int xc    = (int)(px0 + slot * (i + 0.5));
      int yv    = (int)(py1 - (v - vmin) / (vmax - vmin) * h);
      int top   = (yv < yz) ? yv : yz;
      int bot   = (yv < yz) ? yz : yv;
      int bh    = bot - top;
      if(bh < 2) bh = 2;

      color c = (v < 0.0) ? CLR_RED : ((v > 0.0) ? CLR_GREEN : CLR_MUT);
      SetRect("ch_b" + IntegerToString(bi), xc - barW / 2, top, barW, bh, c, c);
      bi++;
   }
   for(int i = bi; i < MAX_BARS; i++)
      SetVis("ch_b" + IntegerToString(i), false);

   SetLbl("ch_cap", g_cx + g_cw - 14, g_chy + 10,
          IntegerToString(span) + " days   |   avg points per trade",
          CLR_MUT, 8, "Arial", ANCHOR_RIGHT_UPPER);

   SetLbl("ch_ymax", px1 + 8, py0 - 4, DoubleToString(vmax, 1), CLR_MUT, 7);
   SetLbl("ch_ymin", px1 + 8, py1 - 10, DoubleToString(vmin, 1), CLR_MUT, 7);
   SetVis("ch_ymax", true);
   SetVis("ch_ymin", true);

   int marks[5];
   marks[0] = 0;
   marks[1] = span / 4;
   marks[2] = span / 2;
   marks[3] = (span * 3) / 4;
   marks[4] = span - 1;

   int lastIdx = -1;
   for(int k = 0; k < 5; k++)
   {
      int idx = marks[k];
      if(k > 0 && idx == lastIdx)
      {
         SetVis("ch_x" + IntegerToString(k), false);
         continue;
      }
      int xx = (int)(px0 + slot * (idx + 0.5));
      if(xx < px0 + 12) xx = px0 + 12;
      if(xx > px1 - 12) xx = px1 - 12;
      SetLbl("ch_x" + IntegerToString(k), xx, py1 + 6, FmtDay(minD + idx), CLR_MUT, 7,
             "Arial", ANCHOR_CENTER);
      SetVis("ch_x" + IntegerToString(k), true);
      lastIdx = idx;
   }
}

void PaintAll()
{
   PaintTop();
   PaintSidebar();
   PaintHeader();
   PaintChart();
   PaintTableHead();
   PaintRows();
   PaintFooter();
}

//+------------------------------------------------------------------+
//| Interaction                                                      |
//+------------------------------------------------------------------+
void SelectGroup(const int gi)
{
   if(gi < 0 || gi >= ArraySize(g_groups)) return;
   g_sel     = gi;
   g_sel_key = g_groups[gi].key;
   g_page    = 0;
   RebuildView();
   QueueCalc();
}

void OnClick(const int x, const int y)
{
   if(InRect(x, y, g_W - 126, 15, 102, 27))
   {
      g_dirty = false;
      g_retry = true;
      ScanHistory();
      ResolveSelection();
      RebuildView();
      QueueCalc();
      PaintAll();
      return;
   }

   int n = ArraySize(g_groups);
   int first = g_ea_page * g_ea_vis;
   for(int i = 0; i < g_ea_vis; i++)
   {
      int gi = first + i;
      if(gi >= n) break;
      if(InRect(x, y, 0, g_ea_y0 + i * EA_H, g_side - 1, EA_H - 2))
      {
         SelectGroup(gi);
         PaintAll();
         return;
      }
   }

   int pages = (n + g_ea_vis - 1) / g_ea_vis;
   if(pages < 1) pages = 1;
   if(pages > 1)
   {
      int yy = g_H - 40;
      if(InRect(x, y, 16, yy, 24, 22) && g_ea_page > 0)
      {
         g_ea_page--;
         PaintSidebar();
         return;
      }
      if(InRect(x, y, g_side - 40, yy, 24, 22) && g_ea_page < pages - 1)
      {
         g_ea_page++;
         PaintSidebar();
         return;
      }
   }

   if(InRect(x, y, g_W - 190, g_H - FOOT_H + 8, 30, 24) && g_page > 0)
   {
      g_page--;
      QueueCalc();
      PaintAll();
      return;
   }

   if(InRect(x, y, g_W - 70, g_H - FOOT_H + 8, 30, 24) && g_page < g_pages - 1)
   {
      g_page++;
      QueueCalc();
      PaintAll();
      return;
   }
}

void UpdateHover(const int x, const int y)
{
   string id = "";

   if(InRect(x, y, g_W - 126, 15, 102, 27))
      id = "refresh";
   else
   {
      int n = ArraySize(g_groups);
      int first = g_ea_page * g_ea_vis;
      for(int i = 0; i < g_ea_vis; i++)
      {
         int gi = first + i;
         if(gi >= n) break;
         if(InRect(x, y, 0, g_ea_y0 + i * EA_H, g_side - 1, EA_H - 2))
         {
            id = "ea" + IntegerToString(i);
            break;
         }
      }

      if(id == "")
      {
         int pages = (n + g_ea_vis - 1) / g_ea_vis;
         if(pages > 1)
         {
            if(InRect(x, y, 16, g_H - 40, 24, 22))              id = "s_prev";
            else if(InRect(x, y, g_side - 40, g_H - 40, 24, 22)) id = "s_next";
         }
      }

      if(id == "")
      {
         if(InRect(x, y, g_W - 190, g_H - FOOT_H + 8, 30, 24))      id = "prev";
         else if(InRect(x, y, g_W - 70, g_H - FOOT_H + 8, 30, 24))  id = "next";
      }

      if(id == "")
      {
         int start = g_page * g_rows;
         int vn = ArraySize(g_view);
         for(int r = 0; r < g_rows; r++)
         {
            if(start + r >= vn) break;
            if(InRect(x, y, g_side + 12, g_y0 + r * ROW_H, g_W - g_side - 24, ROW_H - 2))
            {
               id = "row" + IntegerToString(r);
               break;
            }
         }
      }
   }

   if(id == g_hover) return;
   g_hover = id;

   PaintEaHover();
   PaintRowBgOnly();
   PaintTop();
   PaintFooter();
}

//+------------------------------------------------------------------+
//| History scan                                                     |
//+------------------------------------------------------------------+
void ScanHistory()
{
   datetime to   = TimeCurrent() + 3600;
   datetime from = 0;
   if(InpLookbackDays > 0)
      from = to - (datetime)(InpLookbackDays * 86400);

   ResetGroups();

   if(!HistorySelect(from, to))
   {
      Print("SlippageInspector: HistorySelect failed, error ", GetLastError());
      return;
   }

   int total = HistoryDealsTotal();
   DealRec nd[];
   ArrayResize(nd, 0, (total > 0) ? total : 1);

   for(int i = 0; i < total; i++)
   {
      ulong ticket = HistoryDealGetTicket(i);
      if(ticket == 0) continue;

      int dtype = (int)HistoryDealGetInteger(ticket, DEAL_TYPE);
      if(dtype != DEAL_TYPE_BUY && dtype != DEAL_TYPE_SELL) continue;

      string sym = HistoryDealGetString(ticket, DEAL_SYMBOL);
      if(sym == "") continue;

      long   magic   = HistoryDealGetInteger(ticket, DEAL_MAGIC);
      string comment = HistoryDealGetString(ticket, DEAL_COMMENT);
      string cc      = CleanComment(comment);

      if(magic == 0 && !InpShowManual) continue;

      DealRec d;
      d.ticket  = (long)ticket;
      d.order   = HistoryDealGetInteger(ticket, DEAL_ORDER);
      d.pos_id  = HistoryDealGetInteger(ticket, DEAL_POSITION_ID);
      d.magic   = magic;
      d.sym     = sym;
      d.dt      = (datetime)HistoryDealGetInteger(ticket, DEAL_TIME);
      d.msc     = HistoryDealGetInteger(ticket, DEAL_TIME_MSC);
      if(d.msc <= 0) d.msc = (long)d.dt * 1000;
      d.dtype   = dtype;
      d.entry   = (int)HistoryDealGetInteger(ticket, DEAL_ENTRY);
      d.reason  = (int)HistoryDealGetInteger(ticket, DEAL_REASON);
      d.vol     = HistoryDealGetDouble(ticket, DEAL_VOLUME);
      d.price   = HistoryDealGetDouble(ticket, DEAL_PRICE);
      d.sl      = HistoryDealGetDouble(ticket, DEAL_SL);
      d.tp      = HistoryDealGetDouble(ticket, DEAL_TP);
      d.net     = HistoryDealGetDouble(ticket, DEAL_PROFIT)
                + HistoryDealGetDouble(ticket, DEAL_COMMISSION)
                + HistoryDealGetDouble(ticket, DEAL_SWAP)
                + HistoryDealGetDouble(ticket, DEAL_FEE);

      d.otype  = -1;
      d.oprice = 0.0;
      d.osetup = 0;
      string order_cc = "";
      if(d.order > 0)
      {
         d.otype  = (int)HistoryOrderGetInteger(d.order, ORDER_TYPE);
         d.oprice = HistoryOrderGetDouble(d.order, ORDER_PRICE_OPEN);
         d.osetup = HistoryOrderGetInteger(d.order, ORDER_TIME_SETUP_MSC);
         if(d.osetup <= 0)
            d.osetup = (long)HistoryOrderGetInteger(d.order, ORDER_TIME_SETUP) * 1000;
         order_cc = CleanComment(HistoryOrderGetString(d.order, ORDER_COMMENT));
      }
      if(d.osetup <= 0) d.osetup = d.msc;

      // Prefer the deal comment, then the order comment. The same detected name
      // joins this magic to every other magic used by that EA.
      string gname = (cc != "") ? cc : order_cc;
      d.cc    = gname;
      d.gid   = -1;
      FindOrAddGroup(magic, gname);
      d.calc  = false;
      d.src   = SRC_NONE;
      d.ref   = 0.0;
      d.pts   = 0.0;
      d.cost  = 0.0;

      int k = ArraySize(nd);
      ArrayResize(nd, k + 1);
      CopyDeal(d, nd[k]);
   }

   MergeCalc(nd);

   DealRec sorted[];
   SortDealsByPos(nd, sorted);

   ArrayResize(g_deals, ArraySize(sorted));
   for(int i = 0; i < ArraySize(sorted); i++)
      CopyDeal(sorted[i], g_deals[i]);

   // Include live-only magics before fixing the group index of every deal.
   AddLiveGroups();
   MergeAutoInstanceGroups();
   for(int i = 0; i < ArraySize(g_deals); i++)
   {
      int gi = -1;
      if(g_deals[i].magic != 0) gi = FindGroupByMagic(g_deals[i].magic);
      else if(g_deals[i].cc != "")
      {
         gi = FindGroupByName(g_deals[i].cc);
         if(gi < 0) gi = FindGroupByName(InstanceBaseName(g_deals[i].cc));
      }
      if(gi < 0)
         gi = FindOrAddGroup(g_deals[i].magic, (g_deals[i].magic == 0) ? InstanceBaseName(g_deals[i].cc) : g_deals[i].cc);
      g_deals[i].gid = gi;
   }

   BuildTrades();
   AggregateAllTrades();
   SortTradeOrder();

   for(int i = 0; i < ArraySize(g_groups); i++)
      g_groups[i].count = 0;
   for(int i = 0; i < ArraySize(g_trades); i++)
      if(g_trades[i].gid >= 0 && g_trades[i].gid < ArraySize(g_groups))
         g_groups[g_trades[i].gid].count++;

   SortGroups();
   ApplyRemap();

   g_retry = false;
}

void RefreshAll()
{
   ScanHistory();
   ResolveSelection();
   RebuildView();
   QueueCalc();
   PaintAll();
}

//+------------------------------------------------------------------+
//| Dashboard sync                                                   |
//+------------------------------------------------------------------+
string JsonEscape(const string raw)
{
   string s = raw;
   StringReplace(s, "\\", "\\\\");
   StringReplace(s, "\"", "\\\"");
   StringReplace(s, "\r", "\\r");
   StringReplace(s, "\n", "\\n");
   StringReplace(s, "\t", "\\t");
   return s;
}

// Every detected name is sent with ALL magic numbers attached to that group. The
// dashboard uses this mapping to replace default "EA #<magic>" labels automatically.
string BuildEaNamesJson()
{
   string json = "[";
   int cnt = 0;
   for(int i = 0; i < ArraySize(g_groups); i++)
   {
      if(g_groups[i].comment == "" || g_groups[i].magics == "") continue;
      string parts[];
      int n = StringSplit(g_groups[i].magics, StringGetCharacter(",", 0), parts);
      for(int k = 0; k < n; k++)
      {
         long magic = (long)StringToInteger(parts[k]);
         if(magic == 0) continue;
         if(cnt > 0) json += ",";
         json += "{\"magic_number\":" + IntegerToString(magic)
               + ",\"ea_name\":\"" + JsonEscape(g_groups[i].comment) + "\"}";
         cnt++;
      }
   }
   return json + "]";
}

bool SyncedKeyExists(const string key)
{
   for(int i = 0; i < ArraySize(g_synced_keys); i++)
      if(g_synced_keys[i] == key) return true;
   return false;
}

void RememberSyncedKey(const string key)
{
   if(key == "" || SyncedKeyExists(key)) return;
   int n = ArraySize(g_synced_keys);
   ArrayResize(g_synced_keys, n + 1);
   g_synced_keys[n] = key;
}

// Changes when a position gets a new exit, its volume changes, or its slippage result
// changes (for example an "n/a" trade becomes calculable after a manual refresh).
string TradeSyncKey(const int ti)
{
   return IntegerToString(g_trades[ti].pos_id)
        + "|" + IntegerToString(g_tcount[ti])
        + "|" + IntegerToString(g_trades[ti].close_msc)
        + "|" + DoubleToString(g_trades[ti].out_vol, 2)
        + "|" + (g_trades[ti].ok ? "ok" : "na")
        + "|" + DoubleToString(g_trades[ti].pts, 4)
        + "|" + DoubleToString(g_trades[ti].cost, 4)
        + "|" + IntegerToString(g_trades[ti].src_mask);
}

// Dashboard rows are closing deals. Attach the whole-position result to every
// closing deal ticket belonging to this trade (normally exactly one ticket).
string TradeExitTicketsJson(const int ti)
{
   string json = "[";
   int cnt = 0;
   int st = g_tstart[ti];
   int deals = g_tcount[ti];
   for(int k = 0; k < deals; k++)
   {
      int di = g_td[st + k];
      if(g_deals[di].entry == DEAL_ENTRY_IN) continue;
      if(cnt > 0) json += ",";
      json += "\"" + IntegerToString(g_deals[di].ticket) + "\"";
      cnt++;
   }
   return json + "]";
}

int SendDashboardPayload(const string payload, string &response)
{
   char postData[];
   char resultData[];
   string resultHeaders = "";
   string headers = "Content-Type: application/json\r\n";

   StringToCharArray(payload, postData, 0, WHOLE_ARRAY, CP_UTF8);
   int dataSize = ArraySize(postData) - 1;
   if(dataSize <= 0) return -1;
   ArrayResize(postData, dataSize);

   ResetLastError();
   int code = WebRequest("POST", InpSlippageSyncUrl, headers, 5000,
                         postData, resultData, resultHeaders);
   response = CharArrayToString(resultData, 0, WHOLE_ARRAY, CP_UTF8);
   return code;
}

void SyncDashboard()
{
   if(!InpSyncDashboard || InpSlippageSyncUrl == "" || InpSyncIntervalSec <= 0) return;

   string namesJson = BuildEaNamesJson();
   string rows = "";
   string keys[];
   int batched = 0;
   int pending = 0;
   int maxBatch = 250;

   for(int ti = 0; ti < ArraySize(g_trades); ti++)
   {
      if(g_trades[ti].open || !g_trades[ti].calc) continue;
      string key = TradeSyncKey(ti);
      if(SyncedKeyExists(key)) continue;

      string tickets = TradeExitTicketsJson(ti);
      if(tickets == "[]") continue; // no closing deal ticket for a dashboard row
      if(batched >= maxBatch)
      {
         pending++;
         continue;
      }

      bool ok = g_trades[ti].ok;
      double pts  = ok ? -g_trades[ti].pts  : 0.0;
      double cost = ok ? -g_trades[ti].cost : 0.0;
      long magic  = g_deals[g_td[g_tstart[ti]]].magic;
      if(batched > 0) rows += ",";
      rows += "{\"position_id\":\"" + IntegerToString(g_trades[ti].pos_id) + "\""
            + ",\"tickets\":" + tickets
            + ",\"magic_number\":" + IntegerToString(magic)
            + ",\"status\":\"" + (ok ? "ok" : "na") + "\""
            + ",\"slippage_points\":" + DoubleToString(pts, 4)
            + ",\"slippage_cost\":" + DoubleToString(cost, 4)
            + ",\"source\":\"" + JsonEscape(TradeSrc(ti)) + "\"}";
      int k = ArraySize(keys);
      ArrayResize(keys, k + 1);
      keys[k] = key;
      batched++;
   }

   string account = IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN));
   string payload = "{\"account_number\":\"" + account + "\",\"ea_names\":" + namesJson
                  + ",\"trades\":[" + rows + "]}";
   string response = "";
   int code = SendDashboardPayload(payload, response);

   if(code == 200)
   {
      for(int i = 0; i < batched; i++) RememberSyncedKey(keys[i]);
      string msg = "Dashboard: synced " + IntegerToString(batched) + " trade";
      if(batched != 1) msg += "s";
      if(pending > 0) msg += " (" + IntegerToString(pending) + " queued)";
      if(msg != g_dash_status) { g_dash_status = msg; Print("SlippageInspector: ", msg); }
   }
   else
   {
      string msg;
      if(code == -1)
         msg = "Dashboard: WebRequest failed (" + IntegerToString(GetLastError()) + ") - allow this URL in MT5 Options";
      else
         msg = "Dashboard: HTTP " + IntegerToString(code);
      if(msg != g_dash_status) { g_dash_status = msg; Print("SlippageInspector: ", msg); }
   }
}

//+------------------------------------------------------------------+
//| Lifecycle                                                        |
//+------------------------------------------------------------------+
int VisibleCalcCount()
{
   int c = 0;
   int start = g_page * g_rows;
   int n = ArraySize(g_view);
   for(int i = start; i < start + g_rows && i < n; i++)
      if(g_trades[g_view[i]].calc)
         c++;
   return c;
}

int OnInit()
{
   g_ccy = AccountInfoString(ACCOUNT_CURRENCY);
   if(g_ccy == "") g_ccy = "USD";
   g_money = (g_ccy == "USD") ? "$" : "";

   Layout();
   ChartSetInteger(0, CHART_EVENT_MOUSE_MOVE, true);

   CreateUI();
   RefreshAll();

   EventSetMillisecondTimer(100);
   ChartRedraw();
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   ChartSetInteger(0, CHART_EVENT_MOUSE_MOVE, false);
   ObjectsDeleteAll(0, PFX);
   ChartRedraw();
}

void OnTimer()
{
   if(g_dirty)
   {
      g_dirty = false;
      RefreshAll();
      return;
   }

   if(ArraySize(g_calc) > 0)
   {
      int before = VisibleCalcCount();
      bool changed = false;
      int guard = 4;
      while(guard-- > 0 && ArraySize(g_calc) > 0)
      {
         int ti = g_calc[0];
         ArrayRemove(g_calc, 0, 1);
         CalcTrade(ti);
         changed = true;
      }

      if(changed)
      {
         PaintHeader();
         PaintFooter();
         if(VisibleCalcCount() != before)
            PaintRows();

         g_chart_acc++;
         if(g_chart_acc >= 10)
         {
            g_chart_acc = 0;
            PaintChart();
         }
      }
   }

   if(InpSyncDashboard && InpSlippageSyncUrl != "" && InpSyncIntervalSec > 0)
   {
      datetime now = TimeLocal();
      if(g_last_dash_sync == 0 || now - g_last_dash_sync >= InpSyncIntervalSec)
      {
         g_last_dash_sync = now;
         SyncDashboard();
      }
   }
}

void OnTradeTransaction(const MqlTradeTransaction &trans,
                        const MqlTradeRequest    &request,
                        const MqlTradeResult     &result)
{
   if(trans.type == TRADE_TRANSACTION_DEAL_ADD)
      g_dirty = true;
}

void OnChartEvent(const int id, const long &lparam, const double &dparam, const string &sparam)
{
   if(id == CHARTEVENT_CLICK)
   {
      OnClick((int)lparam, (int)dparam);
      return;
   }

   if(id == CHARTEVENT_MOUSE_MOVE)
   {
      UpdateHover((int)lparam, (int)dparam);
      return;
   }

   if(id == CHARTEVENT_CHART_CHANGE)
   {
      int w = (int)ChartGetInteger(0, CHART_WIDTH_IN_PIXELS);
      int h = (int)ChartGetInteger(0, CHART_HEIGHT_IN_PIXELS);
      int nw = (w < 900) ? 900 : w;
      int nh = (h < 560) ? 560 : h;
      if(nw == g_W && nh == g_H) return;
      Layout();
      RebuildView();
      PaintAll();
   }
}
//+------------------------------------------------------------------+
