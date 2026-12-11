#include "dem/spatial_hash.hpp"

#include <gtest/gtest.h>
#include <random>
#include <set>
#include <utility>
#include <vector>

TEST(SpatialHashTest, MatchesBruteForce3DRandomParticlesWith100PercentRecall) {
  constexpr int N = 400;
  constexpr double cell_size = 0.05;
  constexpr double cutoff = 0.045;

  std::mt19937_64 rng(42);
  std::uniform_real_distribution<double> dist(-0.25, 0.25);

  std::vector<double> x(N), y(N), z(N);
  for (int i = 0; i < N; ++i) {
    x[i] = dist(rng);
    y[i] = dist(rng);
    z[i] = dist(rng);
  }

  std::set<std::pair<int, int>> brute;
  for (int i = 0; i < N; ++i) {
    for (int j = i + 1; j < N; ++j) {
      const double dx = x[j] - x[i];
      const double dy = y[j] - y[i];
      const double dz = z[j] - z[i];
      if (dx * dx + dy * dy + dz * dz <= cutoff * cutoff) {
        brute.emplace(i, j);
      }
    }
  }

  dem::SpatialHash hash(cell_size, N);
  std::set<std::pair<int, int>> found;
  hash.for_each_candidate_pair(x.data(), y.data(), z.data(), N, [&](int i, int j) {
    ASSERT_LT(i, j);
    const double dx = x[j] - x[i];
    const double dy = y[j] - y[i];
    const double dz = z[j] - z[i];
    if (dx * dx + dy * dy + dz * dz <= cutoff * cutoff) {
      auto [it, inserted] = found.emplace(i, j);
      EXPECT_TRUE(inserted) << "Duplicate pair emitted: " << i << ", " << j;
    }
  });

  EXPECT_EQ(found, brute);
}
