#!/usr/bin/env bash
# Runs on the agent VM in a Rex block, as an agent would, with the agent's GitHub access.
# Usage: smoke-agent.sh open REPO BRANCH RESULT_FILE | reviewed REPO PR_NUMBER HEAD LOGIN
#        | close REPO PR_NUMBER BRANCH CLONE
set -euo pipefail

# Prints passed, failed or pending for all check runs on a commit; none counts as pending.
checks() {
  gh api "repos/$1/commits/$2/check-runs" --jq '
    if .total_count == 0 or any(.check_runs[]; .status != "completed") then "pending"
    elif all(.check_runs[]; .conclusion == "success" or .conclusion == "neutral" or .conclusion == "skipped") then "passed"
    else "failed" end'
}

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
      --body "Adds max(values), returning the largest value. Opened by the Switchyard smoke test, which closes it when it finishes.")
    number=${url##*/}
    head=$(git rev-parse HEAD)
    gh pr review "$number" -R "$repo" --comment --body "Smoke test: agents can post reviews."
    for _ in $(seq 60); do
      state=$(checks "$repo" "$head")
      [[ $state == pending ]] || break
      sleep 10
    done
    [[ $state == passed ]] || { echo "The fixture's checks on $head are $state" >&2; exit 1; }
    if output=$(git push origin HEAD:main 2>&1); then
      echo "An agent could update main in $repo" >&2
      exit 1
    fi
    # Only a ruleset rejection shows that the ruleset works. A network error or a
    # non-fast-forward rejection would also fail the push.
    grep -q GH013 <<<"$output" ||
      { echo "The push to main failed without a ruleset rejection: $output" >&2; exit 1; }
    echo "$number $head $work" >"$result"
    ;;
  reviewed)
    # The PR is still at HEAD, its checks passed there, an agent review on GitHub covers that
    # commit, and the planted defect is fixed there.
    repo=$2 number=$3 head=$4 login=$5
    current=$(gh api "repos/$repo/pulls/$number" --jq .head.sha)
    [[ $current == "$head" ]] || { echo "#$number moved to $current" >&2; exit 1; }
    state=$(checks "$repo" "$head")
    [[ $state == passed ]] || { echo "#$number was ready while its checks on $head were $state" >&2; exit 1; }
    reviews=$(gh api "repos/$repo/pulls/$number/reviews?per_page=100" \
      --jq "[.[] | select(.user.login == \"$login\" and .commit_id == \"$head\")] | length")
    ((reviews > 0)) || { echo "No review by $login on $head" >&2; exit 1; }
    fixed=$(mktemp -d)
    gh api "repos/$repo/contents/max.mjs?ref=$head" --jq .content | base64 -d >"$fixed/max.mjs"
    node -e 'import(process.argv[1]).then((m) => process.exit(m.max([2, 3]) === 3 ? 0 : 1))' \
      "$fixed/max.mjs" || { echo "max is still wrong at $head" >&2; exit 1; }
    rm -rf "$fixed"
    ;;
  close)
    gh pr close "$3" -R "$2"
    git -C "$5" push -q origin --delete "$4"
    ;;
  *) exit 2 ;;
esac
