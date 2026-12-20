// Exact Connect 4 solver. Prints the optimal game line with the score of every column at each ply.
// Score convention: positive = side to move wins; |score| = 22 - (winner's stones when it wins).
// Build: cc -O3 -march=native -o solve solve.c      Run: ./solve [moves 1-7] [tt_log2]
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/wait.h>
#include <time.h>

#define W 7
#define H 6
#define SIZE 42
typedef uint64_t u64;

static u64 bottom_mask, board_mask;
static inline u64 bottom(int c) { return 1ULL << (c * (H + 1)); }
static inline u64 top(int c) { return 1ULL << (H - 1 + c * (H + 1)); }
static inline u64 colmask(int c) { return ((1ULL << H) - 1) << (c * (H + 1)); }

typedef struct { u64 cur, mask; int moves; } Pos;

static u64 winning(u64 p, u64 mask) {
  u64 r = (p << 1) & (p << 2) & (p << 3);
  for (int s = H; s <= H + 2; s++) {
    u64 t = (p << s) & (p << 2 * s);
    r |= t & (p << 3 * s); r |= t & (p >> s);
    t = (p >> s) & (p >> 2 * s);
    r |= t & (p << s); r |= t & (p >> 3 * s);
  }
  return r & (board_mask ^ mask);
}
static inline u64 possible(const Pos *P) { return (P->mask + bottom_mask) & board_mask; }
static inline u64 opp_win(const Pos *P) { return winning(P->cur ^ P->mask, P->mask); }
static inline int can_win_next(const Pos *P) { return (winning(P->cur, P->mask) & possible(P)) != 0; }
static inline void play_move(Pos *P, u64 m) { P->cur ^= P->mask; P->mask |= m; P->moves++; }
static inline int can_play(const Pos *P, int c) { return (P->mask & top(c)) == 0; }
static inline u64 move_bit(const Pos *P, int c) { return (P->mask + bottom(c)) & colmask(c); }
static inline int is_winning_col(const Pos *P, int c) { return (winning(P->cur, P->mask) & possible(P) & colmask(c)) != 0; }
static u64 non_losing(const Pos *P) {
  u64 pm = possible(P), ow = opp_win(P), forced = pm & ow;
  if (forced) { if (forced & (forced - 1)) return 0; pm = forced; }
  return pm & ~(ow >> 1);
}
static inline u64 key(const Pos *P) { return P->cur + P->mask; }

// transposition table: upper bounds stored as v, lower bounds as v + 64
static u64 *tt_key; static int8_t *tt_val; static u64 tt_size;
static inline void tt_put(u64 k, int v) { u64 i = k % tt_size; tt_key[i] = k; tt_val[i] = (int8_t)v; }
static inline int tt_get(u64 k) { u64 i = k % tt_size; return tt_key[i] == k ? tt_val[i] : 0; }

static const int order[W] = {3, 2, 4, 1, 5, 0, 6};
static u64 nodes;
#define MINS (-(SIZE) / 2 + 3)
#define MAXS ((SIZE + 1) / 2 - 3)

static int negamax(const Pos *P, int alpha, int beta) {
  nodes++;
  u64 next = non_losing(P);
  if (!next) return -(SIZE - P->moves) / 2;
  if (P->moves >= SIZE - 2) return 0;
  int min = -(SIZE - 2 - P->moves) / 2;
  if (alpha < min) { alpha = min; if (alpha >= beta) return alpha; }
  int max = (SIZE - 1 - P->moves) / 2;
  if (beta > max) { beta = max; if (alpha >= beta) return beta; }
  u64 k = key(P);
  int v = tt_get(k);
  if (v) {
    if (v > MAXS - MINS + 1) { min = v + 2 * MINS - MAXS - 2; if (alpha < min) { alpha = min; if (alpha >= beta) return alpha; } }
    else { max = v + MINS - 1; if (beta > max) { beta = max; if (alpha >= beta) return beta; } }
  }
  // order by number of winning squares created, centre first on ties
  u64 mv[W]; int sc[W], n = 0;
  for (int i = 0; i < W; i++) {
    u64 m = next & colmask(order[i]);
    if (!m) continue;
    int s = __builtin_popcountll(winning(P->cur | m, P->mask));
    int j = n++;
    while (j && sc[j - 1] < s) { mv[j] = mv[j - 1]; sc[j] = sc[j - 1]; j--; }
    mv[j] = m; sc[j] = s;
  }
  for (int i = 0; i < n; i++) {
    Pos Q = *P; play_move(&Q, mv[i]);
    int s = -negamax(&Q, -beta, -alpha);
    if (s >= beta) { tt_put(k, s + MAXS - 2 * MINS + 2); return s; }
    if (s > alpha) alpha = s;
  }
  tt_put(k, alpha - MINS + 1);
  return alpha;
}

static int solve(const Pos *P) {
  if (can_win_next(P)) return (SIZE + 1 - P->moves) / 2;
  int min = -(SIZE - P->moves) / 2, max = (SIZE + 1 - P->moves) / 2;
  while (min < max) {
    int med = min + (max - min) / 2;
    if (med <= 0 && min / 2 < med) med = min / 2;
    else if (med >= 0 && max / 2 > med) med = max / 2;
    int r = negamax(P, med, med + 1);
    if (r <= med) max = r; else min = r;
  }
  return min;
}

#define NONE 99
// score of playing column c from P, from P's side to move
static int child_score(const Pos *P, int c) {
  if (!can_play(P, c)) return NONE;
  if (is_winning_col(P, c)) return (SIZE + 1 - P->moves) / 2;
  Pos Q = *P; play_move(&Q, move_bit(P, c));
  if (Q.moves == SIZE) return 0;
  return -solve(&Q);
}

int main(int argc, char **argv) {
  for (int c = 0; c < W; c++) { bottom_mask |= bottom(c); board_mask |= colmask(c); }
  int lg = argc > 2 ? atoi(argv[2]) : 26;
  tt_size = (1ULL << lg) + 1; // odd size spreads keys under modulo
  tt_key = calloc(tt_size, 8); tt_val = calloc(tt_size, 1);
  Pos P = {0, 0, 0};
  char line[64] = "";
  if (argc > 1) for (char *s = argv[1]; *s; s++) {
    int c = *s - '1';
    if (c < 0 || c >= W || !can_play(&P, c) || is_winning_col(&P, c)) { fprintf(stderr, "bad move %c\n", *s); return 1; }
    play_move(&P, move_bit(&P, c)); strncat(line, s, 1);
  }
  setvbuf(stdout, NULL, _IOLBF, 0);
  printf("start %s\n", line[0] ? line : "(empty)");
  for (;;) {
    int sc[W]; int pfd[W][2]; pid_t pid[W];
    struct timespec t0, t1; clock_gettime(CLOCK_MONOTONIC, &t0);
    // solve the 7 columns in parallel, one process (own TT copy-on-write) each
    for (int c = 0; c < W; c++) {
      pipe(pfd[c]);
      if ((pid[c] = fork()) == 0) { int s = child_score(&P, c); write(pfd[c][1], &s, sizeof s); _exit(0); }
      close(pfd[c][1]);
    }
    for (int c = 0; c < W; c++) { read(pfd[c][0], &sc[c], sizeof sc[c]); close(pfd[c][0]); waitpid(pid[c], NULL, 0); }
    clock_gettime(CLOCK_MONOTONIC, &t1);
    int best = -1;
    for (int i = 0; i < W; i++) { int c = order[i]; if (sc[c] != NONE && (best < 0 || sc[c] > sc[best])) best = c; }
    if (best < 0) break;
    printf("ply %2d  %s to move  scores", P.moves + 1, P.moves % 2 ? "second" : "first ");
    for (int c = 0; c < W; c++) { if (sc[c] == NONE) printf("   ."); else printf(" %+3d", sc[c]); }
    printf("  -> %c%d  (%.1fs)\n", 'a' + best, __builtin_popcountll(P.mask & colmask(best)) + 1,
           (t1.tv_sec - t0.tv_sec) + (t1.tv_nsec - t0.tv_nsec) / 1e9);
    char ch[2] = {(char)('1' + best), 0}; strcat(line, ch);
    int won = is_winning_col(&P, best);
    play_move(&P, move_bit(&P, best));
    if (won || P.moves == SIZE) break;
  }
  printf("line %s\n", line);
  return 0;
}
