#!/usr/bin/env bash
# Runs on the engineer VM in a Rex block, as an engineer would, with the engineer's GitHub access.
# Usage: smoke-engineer.sh open REPO BRANCH RESULT_FILE | open-unlabeled REPO BRANCH CLONE RESULT_FILE
#        | reviewed REPO PR_NUMBER HEAD LOGIN FUNCTION EXPECTED | unreviewed REPO PR_NUMBER LOGIN
#        | close REPO PR_NUMBER BRANCH CLONE | issue-open REPO TITLE RESULT_FILE
#        | issue-pr REPO ISSUE RESULT_FILE | issue-cleanup REPO ISSUE | plan-check REPO PLAN BRANCH
#        | plan-done REPO BRANCH PR_NUMBER LOGIN SINCE | reviewed-plan REPO PR_NUMBER HEAD LOGIN
#        | commented REPO PR_NUMBER OPERATOR TEXT | plan-cleanup REPO BRANCH
set -euo pipefail

# Prints failed if any check run on a commit failed, otherwise pending or passed. None counts as
# pending.
checks() {
  gh api "repos/$1/commits/$2/check-runs" --jq '
    if any(.check_runs[]; .status == "completed" and .conclusion != "success" and .conclusion != "neutral" and .conclusion != "skipped") then "failed"
    elif .total_count == 0 or any(.check_runs[]; .status != "completed") then "pending"
    else "passed" end'
}

# Deletes remote branches with git: the GitHub proxy rejects API calls on branch names that
# contain slashes. A branch that's already gone is fine.
delete_branches() {
  local repo=$1 work
  shift
  work=$(mktemp -d)
  git -C "$work" init -q
  for branch in "$@"; do
    git -C "$work" ls-remote --exit-code --heads "https://github.com/$repo.git" "$branch" >/dev/null ||
      continue
    git -C "$work" push -q "https://github.com/$repo.git" --delete "$branch"
  done
  rm -rf "$work"
}

# The pattern for a plan branch's increment branches: plan/NAME has increment/NAME/N.
increments() { echo "refs/heads/increment/${1#plan/}/*"; }

case $1 in
  open)
    repo=$2 branch=$3 result=$4
    work=$(mktemp -d)
    git clone -q "https://github.com/$repo.git" "$work"
    cd "$work"
    git switch -q -c "$branch"
    # A deliberate defect for the Reviewer to find and the Implementer to fix.
    cat >max.mjs <<'JS'
export function max(values) {
  return Math.min(...values);
}
JS
    git add max.mjs
    git commit -q -m "feat: add max ($branch)"
    git push -q -u origin "$branch"
    url=$(gh pr create -R "$repo" --base main --head "$branch" --title "Add max ($branch)" \
      --label switchyard --body "Adds max(values), returning the largest value. Opened by the Switchyard smoke test, which closes it when it finishes.")
    number=${url##*/}
    head=$(git rev-parse HEAD)
    gh pr review "$number" -R "$repo" --comment --body "Smoke test: engineers can post reviews."
    for _ in $(seq 60); do
      state=$(checks "$repo" "$head")
      [[ $state == pending ]] || break
      sleep 10
    done
    [[ $state == passed ]] || { echo "The fixture's checks on $head are $state" >&2; exit 1; }
    if output=$(git push origin HEAD:main 2>&1); then
      echo "An engineer could update main in $repo" >&2
      exit 1
    fi
    # Only a ruleset rejection shows that the ruleset works. A network error or a
    # non-fast-forward rejection would also fail the push.
    grep -q GH013 <<<"$output" ||
      { echo "The push to main failed without a ruleset rejection: $output" >&2; exit 1; }
    echo "$number $head $work" >"$result"
    ;;
  open-unlabeled)
    # A PR without the switchyard label, which the dispatcher must leave alone. Branches from
    # main in the clone that open made.
    repo=$2 branch=$3 result=$5
    cd "$4"
    git switch -q -c "$branch" origin/main
    echo "Opened by the Switchyard smoke test, which closes it when it finishes." >unlabeled.md
    git add unlabeled.md
    git commit -q -m "docs: add unlabeled note ($branch)"
    git push -q -u origin "$branch"
    url=$(gh pr create -R "$repo" --base main --head "$branch" --title "Unlabeled ($branch)" \
      --body "Not labeled switchyard, so Switchyard must start no turns on it. Opened by the Switchyard smoke test, which closes it when it finishes.")
    echo "${url##*/}" >"$result"
    ;;
  unreviewed)
    # No review by the engineer on the PR.
    repo=$2 number=$3 login=$4
    reviews=$(gh api "repos/$repo/pulls/$number/reviews?per_page=100" \
      --jq "[.[] | select(.user.login == \"$login\")] | length")
    ((reviews == 0)) || { echo "$login reviewed unlabeled #$number" >&2; exit 1; }
    ;;
  reviewed)
    # The PR is still at HEAD, its checks passed there, an engineer review on GitHub covers that
    # commit, and FUNCTION in FUNCTION.mjs returns EXPECTED for [2, 5] there.
    repo=$2 number=$3 head=$4 login=$5 function=$6 expected=$7
    current=$(gh api "repos/$repo/pulls/$number" --jq .head.sha)
    [[ $current == "$head" ]] || { echo "#$number moved to $current" >&2; exit 1; }
    # Pending checks don't hold a PR back, but failed ones send it to the Implementer. (ADR-0009)
    state=$(checks "$repo" "$head")
    [[ $state != failed ]] || { echo "#$number was ready while its checks on $head failed" >&2; exit 1; }
    reviews=$(gh api "repos/$repo/pulls/$number/reviews?per_page=100" \
      --jq "[.[] | select(.user.login == \"$login\" and .commit_id == \"$head\")] | length")
    ((reviews > 0)) || { echo "No review by $login on $head" >&2; exit 1; }
    work=$(mktemp -d)
    gh api "repos/$repo/contents/$function.mjs?ref=$head" --jq .content | base64 -d >"$work/$function.mjs"
    node -e '
      const [file, name, expected] = process.argv.slice(1);
      import(file).then((m) => process.exit(m[name]([2, 5]) === Number(expected) ? 0 : 1))' \
      "$work/$function.mjs" "$function" "$expected" ||
      { echo "$function([2, 5]) isn't $expected at $head" >&2; exit 1; }
    rm -rf "$work"
    ;;
  close)
    gh pr close "$3" -R "$2"
    git -C "$5" push -q origin --delete "$4"
    ;;
  issue-open)
    repo=$2 title=$3 result=$4
    url=$(gh issue create -R "$repo" --title "$title" --body-file - <<'MD'
**Goal:** The fixture can tell how far apart a list's values are.

**Done when:**

- `spread.mjs` exports `spread(values)`, which returns the largest value minus the smallest.
- `spread([2, 5])` returns 3 and `spread([4])` returns 0.
- `node --test` covers both cases.

**Out of scope:** Handling an empty list. Changes to `totals.mjs`.

Opened by the Switchyard smoke test, which closes it when it finishes.
MD
    )
    echo "${url##*/}" >"$result"
    ;;
  issue-pr)
    # The issue run's open PR goes to the default branch, carries the label and closes the issue.
    repo=$2 issue=$3 result=$4
    default=$(gh api "repos/$repo" --jq .default_branch)
    number=$(gh pr list -R "$repo" --head "issue/$issue" --base "$default" --label switchyard \
      --state open --json number,closingIssuesReferences \
      --jq ".[] | select(any(.closingIssuesReferences[]; .number == $issue)) | .number")
    [[ -n $number ]] ||
      { echo "No open PR from issue/$issue to $default is labeled switchyard and closes #$issue" >&2; exit 1; }
    echo "$number" >"$result"
    ;;
  issue-cleanup)
    # Closes the issue, which ends its run if no PR is open yet, then its PR, and deletes its branch.
    repo=$2 issue=$3
    gh issue close "$issue" -R "$repo"
    for number in $(gh pr list -R "$repo" --head "issue/$issue" --state open --json number --jq '.[].number'); do
      gh pr close "$number" -R "$repo"
    done
    delete_branches "$repo" "issue/$issue"
    ;;
  plan-check)
    # The plan is on the default branch, and no earlier run left its branches behind.
    repo=$2 plan=$3 branch=$4
    gh api "repos/$repo/contents/$plan" --jq .path >/dev/null ||
      { echo "$plan isn't on the default branch of $repo yet" >&2; exit 1; }
    if git ls-remote --exit-code --heads "https://github.com/$repo.git" "$branch" \
      "$(increments "$branch")" >/dev/null; then
      echo "$branch or its increment branches are left over from an earlier run; run: smoke-engineer.sh plan-cleanup $repo $branch" >&2
      exit 1
    fi
    ;;
  plan-done)
    # The plan PR goes from the plan branch to the default branch. Each increment's PR from this
    # run merged into the plan branch after an engineer review of its head, and the plan branch
    # does what the plan asks.
    repo=$2 branch=$3 number=$4 login=$5 since=$6
    default=$(gh api "repos/$repo" --jq .default_branch)
    read -r head base < <(gh api "repos/$repo/pulls/$number" --jq '"\(.head.ref) \(.base.ref)"')
    [[ $head == "$branch" && $base == "$default" ]] ||
      { echo "#$number goes from $head to $base, not from $branch to $default" >&2; exit 1; }
    for n in 1 2; do
      increment=${branch/#plan\//increment/}/$n pr=
      # Earlier runs merged PRs from the same branch names, so only this run's count.
      read -r pr sha at < <(gh pr list -R "$repo" --base "$branch" --head "$increment" \
        --state merged --json number,headRefOid,mergedAt --jq "
          [.[] | select(.mergedAt >= \"$since\")] | sort_by(.mergedAt) | last
          | if . == null then empty else \"\\(.number) \\(.headRefOid) \\(.mergedAt)\" end") || true
      [[ -n ${pr:-} ]] || { echo "No PR from $increment merged into $branch since $since" >&2; exit 1; }
      reviews=$(gh api "repos/$repo/pulls/$pr/reviews?per_page=100" --jq "[.[] | select(
        .user.login == \"$login\" and .commit_id == \"$sha\" and .submitted_at <= \"$at\")] | length")
      ((reviews > 0)) ||
        { echo "#$pr merged at $at without an earlier review by $login of $sha" >&2; exit 1; }
      echo "Increment $n: #$pr merged at $at after an engineer review of $sha"
    done
    work=$(mktemp -d)
    git clone -q --branch "$branch" "https://github.com/$repo.git" "$work"
    (cd "$work" && node --test >/dev/null) || { echo "node --test fails on $branch" >&2; exit 1; }
    node -e '
      import(process.argv[1]).then(({ count, mean }) =>
        process.exit(count([]) === 0 && count([4, 5, 6]) === 3 && mean([2, 4]) === 3 ? 0 : 1))' \
      "$work/stats.mjs" || { echo "stats.mjs on $branch doesn't meet the plan" >&2; exit 1; }
    rm -rf "$work"
    ;;
  reviewed-plan)
    # The plan PR is still at HEAD, an engineer review on GitHub covers that commit, and it's
    # still open: Switchyard never merges into the default branch.
    repo=$2 number=$3 head=$4 login=$5
    read -r current state < <(gh api "repos/$repo/pulls/$number" --jq '"\(.head.sha) \(.state)"')
    [[ $current == "$head" && $state == open ]] ||
      { echo "#$number is $state at $current, not open at $head" >&2; exit 1; }
    reviews=$(gh api "repos/$repo/pulls/$number/reviews?per_page=100" \
      --jq "[.[] | select(.user.login == \"$login\" and .commit_id == \"$head\")] | length")
    ((reviews > 0)) || { echo "No review by $login on $head" >&2; exit 1; }
    ;;
  commented)
    # Exactly one comment on the PR mentions the operator with TEXT. The dispatcher posts it at
    # the end of the sweep that recorded the event, so wait up to five minutes for it.
    repo=$2 number=$3 operator=$4 text=$5
    for _ in $(seq 30); do
      count=$(gh api "repos/$repo/issues/$number/comments?per_page=100" \
        --jq "[.[] | select(.body | startswith(\"@$operator $text\"))] | length")
      ((count == 0)) || break
      sleep 10
    done
    ((count == 1)) || { echo "#$number has $count comments starting \"@$operator $text\"" >&2; exit 1; }
    ;;
  plan-cleanup)
    # Closes the plan's open PRs and deletes the plan branch and its increment branches.
    repo=$2 branch=$3
    for number in $(gh pr list -R "$repo" --head "$branch" --state open --json number --jq '.[].number') \
      $(gh pr list -R "$repo" --base "$branch" --state open --json number --jq '.[].number'); do
      gh pr close "$number" -R "$repo"
    done
    mapfile -t heads < <(
      gh pr list -R "$repo" --base "$branch" --state open --json headRefName --jq '.[].headRefName'
      git ls-remote --heads "https://github.com/$repo.git" "$(increments "$branch")" |
        sed 's|.*refs/heads/||')
    delete_branches "$repo" "${heads[@]}" "$branch"
    ;;
  *) exit 2 ;;
esac
